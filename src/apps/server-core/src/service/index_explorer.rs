use super::{OfflineDebugLease, ServerCore};
use crate::{ServerCoreError, ServerCoreResult, fetch::sha256_file};
use serde::Serialize;
use std::{collections::HashMap, sync::atomic::Ordering, time::Duration};

const SAMPLE_POINTS: u32 = 4096;
const SAMPLE_SEED: u32 = 1729;
const MAX_INDEX_BYTES: u64 = 384 << 20;

type Point = (u64, String, u32, u32, [f32; 3], [f32; 3]);

#[derive(Serialize)]
pub struct LiveIndex {
    pub model_id: String,
    pub revision: u64,
    pub sha256: String,
    pub vectors: i64,
    pub explained: [f32; 3],
    pub points: Vec<Point>,
    #[serde(skip)]
    basis: rvcn::IndexProjection,
    #[serde(skip)]
    rows: HashMap<i64, Option<[f32; 3]>>,
}

#[derive(Serialize)]
pub struct LiveIndexReading {
    pub sample: i64,
    pub input: [f32; 3],
    pub mixed: [f32; 3],
    pub protected: [f32; 3],
    pub search_ms: f64,
    pub hits: Vec<(String, f32, f32, Option<[f32; 3]>)>,
}

impl LiveIndex {
    pub fn reading(&self, features: &rvcn::FeatureSnapshot) -> Option<LiveIndexReading> {
        if features.valid == 0 || features.index_active == 0 {
            return None;
        }
        let input = self.basis.project(&features.input);
        let mixed = self.basis.project(&features.mixed);
        let protected = self.basis.project(&features.protected_phone);
        if !input
            .into_iter()
            .chain(mixed)
            .chain(protected)
            .all(f32::is_finite)
        {
            return None;
        }
        let hits = (0..(features.hit_count as usize).min(features.hit_ids.len()))
            .filter_map(|i| {
                let id = features.hit_ids[i];
                let distance = features.hit_distances[i];
                let weight = features.hit_weights[i];
                (distance.is_finite() && weight.is_finite()).then(|| {
                    (
                        id.to_string(),
                        distance,
                        weight,
                        self.rows.get(&id).copied().flatten(),
                    )
                })
            })
            .collect();
        Some(LiveIndexReading {
            sample: features.input_sample,
            input,
            mixed,
            protected,
            search_ms: features.index_ms,
            hits,
        })
    }
}

fn conflict(message: &str) -> ServerCoreError {
    ServerCoreError::new("conflict", message)
}

impl ServerCore {
    /// Project an INDEX once while stopped. The runtime cache keeps compact coordinates only.
    pub fn prepare_live_index(&self, cancelled: impl Fn() -> bool) -> ServerCoreResult<LiveIndex> {
        let model_id = self
            .settings()
            .model_id
            .ok_or_else(|| ServerCoreError::not_found("no model selected"))?;
        self.inspect_index(cancelled, |index, _, revision, sha, stopped| {
            let (view, points) = index.view()?;
            let basis = index.projection()?;
            let vectors = view.index.vectors;
            let mut rows = HashMap::new();
            for first in (0..vectors as u64).step_by(2048) {
                if stopped() {
                    return Err(conflict("index preparation cancelled"));
                }
                for (id, xyz) in
                    index.project_rows(first, (vectors as u64 - first).min(2048) as u32)?
                {
                    rows.entry(id)
                        .and_modify(|existing| {
                            if *existing != Some(xyz) {
                                *existing = None;
                            }
                        })
                        .or_insert(Some(xyz));
                }
            }
            if stopped() {
                return Err(conflict("index preparation cancelled"));
            }
            Ok(LiveIndex {
                model_id,
                revision,
                sha256: sha.into(),
                vectors,
                explained: view.explained,
                basis,
                rows,
                points: points
                    .into_iter()
                    .map(|p| {
                        (
                            p.row,
                            p.id.to_string(),
                            p.list,
                            p.list_size,
                            p.position,
                            p.centroid,
                        )
                    })
                    .collect(),
            })
        })
    }

    pub fn debug_generation(&self) -> u64 {
        self.shared.desired.lock().unwrap().generation
    }

    pub fn debug_index_identity(&self) -> Option<(String, u64)> {
        let desired = self.shared.desired.lock().unwrap();
        Some((desired.model.clone()?, desired.index_rev?))
    }

    /// The callback and the index both stay on one offline worker thread.
    pub fn inspect_index<T>(
        &self,
        cancelled: impl Fn() -> bool,
        inspect: impl FnOnce(
            &mut rvcn::IndexExplorer,
            u64,
            u64,
            &str,
            &dyn Fn() -> bool,
        ) -> ServerCoreResult<T>,
    ) -> ServerCoreResult<T> {
        let (model, revision, generation, _lease) = {
            let _reset = self
                .shared
                .reset_lock
                .try_lock()
                .map_err(|_| conflict("a reset is active"))?;
            let mut d = self.shared.desired.lock().unwrap();
            if cancelled() || d.running || self.shared.offline_debug_active.load(Ordering::Acquire)
            {
                return Err(conflict(
                    "stop live conversion and other offline jobs first",
                ));
            }
            let model = d
                .model
                .clone()
                .ok_or_else(|| ServerCoreError::not_found("no model selected"))?;
            let revision = d
                .index_rev
                .ok_or_else(|| ServerCoreError::not_found("no index for the selected model"))?;
            self.shared
                .offline_debug_active
                .store(true, Ordering::Release);
            let lease = OfflineDebugLease(&self.shared.offline_debug_active);
            d.engine_epoch += 1;
            d.generation += 1;
            (model, revision, d.generation, lease)
        };
        self.shared.wake.notify_all();
        let stop = || {
            cancelled()
                || self.shared.shutdown.load(Ordering::Acquire)
                || self.shared.desired.lock().unwrap().generation != generation
        };
        if !self.wait_applied(generation, Duration::from_secs(5)) || stop() {
            return Err(conflict("the index inspection is no longer current"));
        }
        let path = self
            .shared
            .store
            .index_path(&model)?
            .ok_or_else(|| ServerCoreError::not_found("the selected index was removed"))?;
        let bytes = std::fs::metadata(&path)
            .map_err(|_| ServerCoreError::new("io", "could not inspect the index file"))?
            .len();
        if bytes > MAX_INDEX_BYTES {
            return Err(ServerCoreError::new(
                "too_large",
                "the index exceeds the offline diagnostic file limit",
            ));
        }
        let sha = sha256_file(&path, &stop)
            .map_err(|_| ServerCoreError::new("io", "could not read the index file"))?;
        if stop() {
            return Err(conflict("the index inspection is no longer current"));
        }
        let mut engine = rvcn::IndexExplorer::open(&path, SAMPLE_POINTS, SAMPLE_SEED)?;
        if stop() || self.shared.store.get(&model)?.index_rev != revision {
            return Err(conflict("the selected index changed"));
        }
        inspect(&mut engine, generation, revision, &sha, &stop)
    }
}
