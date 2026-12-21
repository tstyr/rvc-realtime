use super::{OfflineDebugLease, ServerCore};
use crate::{ServerCoreError, ServerCoreResult, fetch::sha256_file};
use std::{sync::atomic::Ordering, time::Duration};

const SAMPLE_POINTS: u32 = 4096;
const SAMPLE_SEED: u32 = 1729;
const MAX_INDEX_BYTES: u64 = 384 << 20;

fn conflict(message: &str) -> ServerCoreError {
    ServerCoreError::new("conflict", message)
}

impl ServerCore {
    pub fn debug_generation(&self) -> u64 {
        self.shared.desired.lock().unwrap().generation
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
