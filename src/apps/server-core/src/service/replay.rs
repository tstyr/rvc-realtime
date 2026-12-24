//! An offline stream built from a read-only snapshot of the selected model and settings.
use super::{Desired, EngineKey, OfflineDebugLease, ServerCore};
use crate::{
    ModelSettings, ServerCoreError, ServerCoreResult, SettingsView, SharedState,
    fetch::sha256_file, noise_gate::NoiseGate,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::atomic::Ordering,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

mod trace;
pub use trace::ReplayF0Trace;
use trace::TraceBuilder;
mod quality;
use quality::QualityTrace;
pub use quality::ReplayQualityTrace;
mod features;
use super::formant;
use features::{FeatureTrace, ReplayFeatureFrame};
mod layer;
use layer::{LayerRequest, ReplayLayer};

pub const MAX_REPLAY_SECONDS: usize = 30;
const SEED: u64 = 42;

#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ReplayOptions {
    pub model_id: Option<String>,
    pub backend: Option<String>,
    pub pitch_shift: Option<f64>,
    pub index_ratio: Option<f64>,
    pub protect: Option<f64>,
    pub chunk_sec: Option<f64>,
    pub context_sec: Option<f64>,
    pub formant_shift: Option<f64>,
    pub coherent_chunks: Option<bool>,
    pub steady_sola: Option<bool>,
    pub unvoiced_f0: Option<bool>,
    pub adaptive_index: Option<f64>,
    pub capture_f0: bool,
    pub capture_quality: bool,
    pub capture_features: bool,
    pub capture_layer: Option<LayerRequest>,
    pub capture_processed: bool,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct ReplayProgress {
    pub input_frames: usize,
    pub processed_frames: usize,
    pub engine_ready: bool,
}

#[derive(Serialize)]
pub struct ReplayManifest {
    pub schema_version: u32,
    pub version: &'static str,
    pub commit: Option<&'static str>,
    pub started_unix_ms: u64,
    pub elapsed_ms: f64,
    pub process_ms: f64,
    pub build_ms: f64,
    pub formant_ms: f64,
    pub formant_shift: f64,
    pub seed: u64,
    pub backend: &'static str,
    pub description: String,
    pub settings: SettingsView,
    pub has_f0: bool,
    pub index_revision: Option<u64>,
    pub model_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_extractor_sha256: Option<String>,
    pub index_sha256: Option<String>,
    pub input_pcm_sha256: String,
    pub sample_rate: u32,
    pub input_frames: usize,
    pub output_frames: usize,
    pub latency_samples: usize,
    pub chunks: u64,
}

pub struct ReplayResult {
    pub manifest: ReplayManifest,
    pub output: Vec<f32>,
    pub f0_trace: Option<ReplayF0Trace>,
    pub quality: Option<ReplayQualityTrace>,
    pub features: Vec<ReplayFeatureFrame>,
    pub layer: Option<ReplayLayer>,
    pub processed_input: Option<Vec<f32>>,
}

fn conflict(message: &str) -> ServerCoreError {
    ServerCoreError::new("conflict", message)
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn valid_size(sample_rate: u32, frames: usize) -> bool {
    (8_000..=192_000).contains(&sample_rate)
        && sample_rate.is_multiple_of(100)
        && frames > 0
        && frames <= sample_rate as usize * MAX_REPLAY_SECONDS
}

fn checksum(path: &Path, stop: &dyn Fn() -> bool) -> ServerCoreResult<String> {
    sha256_file(path, stop)
        .map_err(|_| ServerCoreError::new("io", "could not read a replay model asset"))
}

fn apply_overrides(d: &mut Desired, options: ReplayOptions) -> ServerCoreResult<()> {
    if let Some(backend) = options.backend {
        d.global.backend = backend;
    }
    let base = &d.model_settings;
    let duration = |override_sec: Option<f64>, current: u32| {
        override_sec
            .map(|value| {
                crate::settings::duration_centiseconds(value).ok_or_else(|| {
                    ServerCoreError::invalid("replay durations must be multiples of 0.01 seconds")
                })
            })
            .unwrap_or(Ok(current))
    };
    d.model_settings = ModelSettings {
        pitch_shift: options.pitch_shift.unwrap_or(base.pitch_shift),
        index_ratio: options.index_ratio.unwrap_or(base.index_ratio),
        protect: options.protect.unwrap_or(base.protect),
        chunk_cs: duration(options.chunk_sec, base.chunk_cs)?,
        context_cs: duration(options.context_sec, base.context_cs)?,
        coherent_chunks: options.coherent_chunks.unwrap_or(base.coherent_chunks),
        steady_sola: options.steady_sola.unwrap_or(base.steady_sola),
        unvoiced_f0: options.unvoiced_f0.unwrap_or(base.unvoiced_f0),
        adaptive_index: options.adaptive_index.unwrap_or(base.adaptive_index),
        ..base.clone()
    };
    d.global.passthrough = false;
    Ok(())
}

fn append_output(
    output: &mut Vec<f32>,
    block: &[f32],
    limit: usize,
    gate: &mut NoiseGate,
    mute_after_ms: u32,
    gain: f32,
) -> ServerCoreResult<()> {
    let start = output.len();
    let count = block.len().min(limit.saturating_sub(start));
    output.extend_from_slice(&block[..count]);
    let added = &mut output[start..];
    gate.process_output(added, mute_after_ms);
    for sample in added {
        if !sample.is_finite() {
            return Err(ServerCoreError::new(
                "engine",
                "replay produced non-finite audio",
            ));
        }
        *sample = (*sample * gain).clamp(-1.0, 1.0);
    }
    Ok(())
}

fn prepare_input(block: &mut [f32], gain: f32, gate: &mut NoiseGate, threshold: Option<f32>) {
    for sample in &mut *block {
        *sample *= gain;
    }
    gate.process_input(block, threshold);
}

impl ServerCore {
    /// Run on a dedicated, short-lived thread. Engine creation may set that thread's CPU affinity.
    pub fn replay(
        &self,
        sample_rate: u32,
        mut input: Vec<f32>,
        options: ReplayOptions,
        cancelled: impl Fn() -> bool,
        progress: impl Fn(ReplayProgress),
    ) -> ServerCoreResult<ReplayResult> {
        if !valid_size(sample_rate, input.len()) {
            return Err(ServerCoreError::invalid(
                "invalid replay sample rate or duration",
            ));
        }
        let formant_shift = options.formant_shift.unwrap_or(0.0);
        let layer = options.capture_layer;
        if layer.is_some_and(|r| {
            !(0..=16).contains(&r.layer)
                || u64::from(r.at_ms) * u64::from(sample_rate) >= input.len() as u64 * 1000
        }) {
            return Err(ServerCoreError::invalid(
                "layer request is outside the replay input",
            ));
        }
        if !(-3.0..=3.0).contains(&formant_shift) {
            return Err(ServerCoreError::invalid(
                "formant shift must be between -3 and 3",
            ));
        }
        let mut digest = Sha256::new();
        for &sample in &input {
            if !sample.is_finite() || !(-1.0..=1.0).contains(&sample) {
                return Err(ServerCoreError::invalid(
                    "replay input must be finite normalized PCM",
                ));
            }
            digest.update(sample.to_le_bytes());
        }
        let input_pcm_sha256 = format!("{:x}", digest.finalize());
        let start = Instant::now();
        let started_unix_ms = unix_ms();
        let capture_f0 = options.capture_f0;
        let capture_features = options.capture_features;
        let capture_quality = options.capture_quality;
        let capture_processed = options.capture_processed;
        let shared_models = self.shared_models.status();

        let (snapshot, key, lease) = {
            let _reset = self
                .shared
                .reset_lock
                .try_lock()
                .map_err(|_| conflict("a reset is active"))?;
            let mut desired = self.shared.desired.lock().unwrap();
            if cancelled()
                || desired.running
                || self.shared.offline_debug_active.load(Ordering::Acquire)
            {
                return Err(conflict("stop live conversion and any other replay first"));
            }
            let mut snapshot = desired.clone();
            let id = options
                .model_id
                .clone()
                .or_else(|| snapshot.model.clone())
                .ok_or_else(|| conflict("no model is selected"))?;
            let model = self.shared.store.get(&id)?;
            if snapshot.model.as_deref() != Some(&id) {
                snapshot.model = Some(id.clone());
                snapshot.model_settings = model.settings.clone();
                snapshot.index_rev = model.has_index.then_some(model.index_rev);
            }
            apply_overrides(&mut snapshot, options)?;
            snapshot.model_settings.validate(Some(model.n_speakers))?;
            if !matches!(snapshot.global.backend.as_str(), "cpu" | "directml") {
                return Err(ServerCoreError::new(
                    "unsupported",
                    "replay supports CPU and DirectML",
                ));
            }
            if shared_models.busy()
                || shared_models.hubert.state != SharedState::Ready
                || (model.has_f0 && shared_models.rmvpe.state != SharedState::Ready)
            {
                return Err(conflict("the shared models for replay are not ready"));
            }
            let key = EngineKey::for_model(&snapshot, &id);
            self.shared
                .offline_debug_active
                .store(true, Ordering::Release);
            let lease = OfflineDebugLease(&self.shared.offline_debug_active);
            // Free a cached live engine before allocating another GPU stream.
            desired.engine_epoch += 1;
            desired.generation += 1;
            snapshot.generation = desired.generation;
            (snapshot, key, lease)
        };
        let _lease = lease;
        self.shared.wake.notify_all();
        let stopped = || {
            cancelled()
                || self.shared.shutdown.load(Ordering::Acquire)
                || self.shared.desired.lock().unwrap().generation != snapshot.generation
        };
        let ensure_current = || {
            if stopped() {
                Err(conflict("replay stopped or its configuration changed"))
            } else {
                Ok(())
            }
        };
        progress(ReplayProgress {
            input_frames: input.len(),
            ..ReplayProgress::default()
        });
        if !self.wait_applied(snapshot.generation, Duration::from_secs(5)) {
            return Err(conflict("live conversion did not release its engine"));
        }
        ensure_current()?;

        let mut config = self.shared.engine_config(&snapshot, &key, None)?;
        if key.index.is_some() && config.index.is_none() {
            return Err(conflict("the selected index changed"));
        }
        config.in_sample_rate = Some(sample_rate);
        config.out_sample_rate = Some(sample_rate);
        config.seed = Some(SEED);
        let model_sha256 = checksum(&config.synth, &stopped)?;
        let feature_extractor_sha256 = capture_features
            .then(|| checksum(&config.hubert, &stopped))
            .transpose()?;
        let index_sha256 = config
            .index
            .as_deref()
            .map(|path| checksum(path, &stopped))
            .transpose()?;
        ensure_current()?;
        let mut engine = rvcn::Engine::new(&config)?;
        engine.set_loudness_follow(snapshot.global.loudness_follow as f32)?;
        engine.set_quality(snapshot.model_settings.quality())?;
        ensure_current()?;
        if let Some(request) = layer {
            engine.arm_layer(request.layer, i64::from(request.at_ms) * 16)?;
        }
        let current_index = || -> ServerCoreResult<()> {
            let meta = self.shared.store.get(&key.model)?;
            if snapshot.index_rev != meta.has_index.then_some(meta.index_rev) {
                return Err(conflict("the replay index changed"));
            }
            Ok(())
        };
        current_index()?;
        let info = engine.info().clone();
        let nominal_latency = (info.latency_sec * f64::from(sample_rate) - 1e-9).ceil() as usize;
        let limit = input.len() + nominal_latency;
        let block_len = sample_rate as usize * key.chunk_ms as usize / 1000;
        let mut output = Vec::with_capacity(limit);
        let global = &snapshot.global;
        let in_gain = 10f32.powf(global.input_gain_db as f32 / 20.0);
        let out_gain = 10f32.powf(global.output_gain_db as f32 / 20.0);
        let threshold = global.noise_gate.then_some(global.noise_gate_db as f32);
        let mute_after_ms =
            ((info.latency_sec + info.context_sec + info.chunk_sec) * 1000.0).ceil() as u32;
        let mut gate = NoiseGate::default();
        gate.set_rates(sample_rate, sample_rate);
        let (warped, formant_ms) = if formant_shift != 0.0 {
            let prep_start = Instant::now();
            let mut prepared = input.clone();
            let mut pre_gate = gate.clone();
            for block in prepared.chunks_mut(block_len) {
                ensure_current()?;
                prepare_input(block, in_gain, &mut pre_gate, threshold);
            }
            let warped = formant::warp(&prepared, sample_rate, formant_shift, &stopped);
            ensure_current()?;
            let warped = warped
                .ok_or_else(|| ServerCoreError::new("engine", "formant preprocessing failed"))?;
            (Some(warped), prep_start.elapsed().as_secs_f64() * 1000.0)
        } else {
            (None, 0.0)
        };
        let input_frames = input.len();
        let mut trace =
            (capture_f0 && info.has_f0).then(|| TraceBuilder::new(input_frames, sample_rate));
        let mut quality = capture_quality.then(|| QualityTrace::new(input_frames, sample_rate));
        let mut features = capture_features.then(|| FeatureTrace::new(input_frames, sample_rate));
        let mut current = ReplayProgress {
            input_frames,
            processed_frames: 0,
            engine_ready: true,
        };
        progress(current);
        let process_start = Instant::now();
        for block in input.chunks_mut(block_len) {
            ensure_current()?;
            prepare_input(block, in_gain, &mut gate, threshold);
            let converted = if let Some(warped) = &warped {
                let first = current.processed_frames;
                engine.process_with_features(block, &warped[first..first + block.len()])?
            } else {
                engine.process(block)?
            };
            append_output(
                &mut output,
                converted,
                limit,
                &mut gate,
                mute_after_ms,
                out_gain,
            )?;
            if let Some(trace) = &mut trace {
                trace.collect(&engine);
            }
            if let Some(features) = &mut features {
                features.collect(&engine);
            }
            if let Some(quality) = &mut quality {
                quality.collect(&engine);
            }
            current.processed_frames += block.len();
            progress(current);
        }
        ensure_current()?;
        if trace.is_some() || features.is_some() || quality.is_some() {
            loop {
                ensure_current()?;
                let (tail, done) = engine.flush_step()?;
                append_output(&mut output, tail, limit, &mut gate, mute_after_ms, out_gain)?;
                if let Some(trace) = &mut trace {
                    trace.collect(&engine);
                }
                if let Some(features) = &mut features {
                    features.collect(&engine);
                }
                if let Some(quality) = &mut quality {
                    quality.collect(&engine);
                }
                if done {
                    break;
                }
            }
        } else {
            append_output(
                &mut output,
                engine.flush()?,
                limit,
                &mut gate,
                mute_after_ms,
                out_gain,
            )?;
        }
        ensure_current()?;
        current_index()?;
        if output.len() != limit {
            return Err(ServerCoreError::new(
                "engine",
                "replay returned incomplete audio",
            ));
        }
        let process_ms = process_start.elapsed().as_secs_f64() * 1000.0;
        let f0_trace = trace.and_then(|trace| {
            trace.finish(
                sample_rate,
                input_frames,
                nominal_latency,
                snapshot.model_settings.pitch_shift,
            )
        });
        let layer = if layer.is_some() {
            engine.layer_snapshot()?.map(ReplayLayer::from)
        } else {
            None
        };
        Ok(ReplayResult {
            manifest: ReplayManifest {
                schema_version: 1,
                version: env!("CARGO_PKG_VERSION"),
                commit: option_env!("GITHUB_SHA"),
                started_unix_ms,
                elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
                process_ms,
                build_ms: info.build_ms,
                formant_ms,
                formant_shift,
                seed: SEED,
                backend: info.backend.name(),
                description: info.description,
                settings: SettingsView {
                    model_id: snapshot.model,
                    model: Some(snapshot.model_settings),
                    global: snapshot.global,
                },
                has_f0: info.has_f0,
                index_revision: if info.index_loaded { key.index } else { None },
                model_sha256,
                feature_extractor_sha256,
                index_sha256,
                input_pcm_sha256,
                sample_rate,
                input_frames,
                output_frames: output.len(),
                latency_samples: nominal_latency,
                chunks: engine.position().chunks,
            },
            output,
            f0_trace,
            quality: quality.map(QualityTrace::finish),
            features: features.map_or_else(Vec::new, |trace| trace.frames),
            layer,
            processed_input: capture_processed.then(|| warped.unwrap_or(input)),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_bounds_are_checked_before_engine_creation() {
        assert!(valid_size(192_000, 30 * 192_000));
        assert!(valid_size(44_100, 2_345));
        assert!(!valid_size(192_000, 30 * 192_000 + 1));
        assert!(!valid_size(22_050, 100));
        assert!(!valid_size(48_000, 0));
    }

    #[test]
    fn replay_output_keeps_the_requested_length_and_checks_finite_samples() {
        let mut output = Vec::new();
        let mut gate = NoiseGate::default();
        append_output(&mut output, &[0.3, -0.4, 0.75], 5, &mut gate, 300, 2.0).unwrap();
        append_output(&mut output, &[0.1, 0.2, 0.2], 5, &mut gate, 300, 2.0).unwrap();
        assert_eq!(output, [0.6, -0.8, 1.0, 0.2, 0.4]);
        assert!(append_output(&mut output, &[f32::INFINITY], 6, &mut gate, 300, 1.0).is_err());
    }
}
