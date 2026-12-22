//! Opt-in diagnostic snapshots of active conversion. Consumers read them outside the audio worker.
use crate::service::{InputKind, OutputKind};
use crate::{EngineStatus, SettingsView};
use rvcn::F0Snapshot;
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, AtomicUsize, Ordering},
};

mod live;
mod wave;
pub use live::{
    DebugLiveProbe, DiagnosticLane, DiagnosticSample, LIVE_FEATURE, LIVE_SPECTRUM, LIVE_WAVE,
};
pub(crate) use live::{LiveCapture, LiveMark};
pub use wave::{DebugWaveProbe, DebugWaveState, MAX_DEBUG_WAVE_SECONDS};
pub(crate) use wave::{WaveCapture, WaveMark};

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DebugChannel {
    Performance,
    Buffers,
    Pitch,
}

#[derive(Serialize)]
pub struct DebugContext {
    pub engine: EngineStatus,
    pub settings: SettingsView,
    pub index_revision: Option<u64>,
    pub stream_generation: u64,
    pub(crate) first_block: u64,
    pub input: InputKind,
    pub output: OutputKind,
    pub(crate) generation: u64,
    #[serde(skip)]
    pub(crate) audio_session: Option<u64>,
}

impl DebugContext {
    pub fn pitch_supported(&self) -> bool {
        !self.settings.global.passthrough
            && self.engine.has_f0
            && matches!(self.engine.backend.as_str(), "cpu" | "directml")
    }
}

#[derive(Serialize)]
pub struct DebugSnapshot {
    pub block_id: u64,
    #[serde(flatten)]
    pub metrics: DebugMetrics,
}

#[derive(Serialize)]
#[serde(tag = "channel", rename_all = "snake_case")]
pub enum DebugMetrics {
    Performance { timings: Option<DebugTimings> },
    Buffers { queues: DebugQueues },
    Pitch { pitch: Option<DebugPitchSnapshot> },
}

#[derive(Serialize)]
pub struct DebugPitchSnapshot {
    pub chunk: i64,
    pub sample_rate: u32,
    pub hop_samples: u32,
    pub rmvpe_first_sample: i64,
    pub conditioning_first_sample: i64,
    pub synth_tail_first_sample: i64,
    /// RMVPE Hz, synthesis conditioning Hz, and the coarse pitch code, respectively.
    pub frames: Vec<(f32, f32, i32)>,
}

#[derive(Default)]
pub(crate) struct PitchCapture {
    next_id: AtomicU64,
    active: AtomicU64,
    pending: AtomicU64,
    pub(crate) latest: Mutex<PitchReading>,
}

#[derive(Clone, Default)]
pub(crate) struct PitchReading {
    pub(crate) probe_id: u64,
    pub(crate) generation: u64,
    pub(crate) audio_session: Option<u64>,
    pub(crate) block_id: u64,
    pub(crate) snapshot: F0Snapshot,
}

impl PitchReading {
    pub(crate) fn measurement(&self) -> DebugPitchSnapshot {
        let data = &self.snapshot;
        DebugPitchSnapshot {
            chunk: data.chunk(),
            sample_rate: data.sample_rate(),
            hop_samples: data.hop_samples(),
            rmvpe_first_sample: data.rmvpe_first_sample(),
            conditioning_first_sample: data.conditioning_first_sample(),
            synth_tail_first_sample: data.synth_tail_first_sample(),
            frames: data
                .frames()
                .iter()
                .map(|f| (f.rmvpe_hz, f.conditioning_hz, f.coarse_pitch))
                .collect(),
        }
    }
}

impl PitchCapture {
    pub(crate) fn subscribe(self: &Arc<Self>) -> Option<DebugPitchProbe> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        self.active
            .compare_exchange(0, id, Ordering::Acquire, Ordering::Relaxed)
            .ok()?;
        Some(DebugPitchProbe {
            capture: self.clone(),
            id,
        })
    }

    pub(crate) fn take_request(&self) -> Option<u64> {
        let pending = self.pending.load(Ordering::Relaxed);
        if pending == 0 {
            return None;
        }
        self.pending
            .compare_exchange(pending, 0, Ordering::Relaxed, Ordering::Relaxed)
            .ok()?;
        (self.active.load(Ordering::Relaxed) == pending).then_some(pending)
    }
}

pub struct DebugPitchProbe {
    capture: Arc<PitchCapture>,
    pub(crate) id: u64,
}

impl DebugPitchProbe {
    pub fn request(&self) {
        self.capture.pending.store(self.id, Ordering::Relaxed);
    }
}

impl Drop for DebugPitchProbe {
    fn drop(&mut self) {
        self.capture.pending.store(0, Ordering::Relaxed);
        self.capture.active.store(0, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pitch_requests_are_coalesced_and_cancelled_with_the_probe() {
        let capture = Arc::new(PitchCapture::default());
        assert_eq!(capture.take_request(), None);
        let first = capture.subscribe().unwrap();
        assert!(capture.subscribe().is_none());
        first.request();
        first.request();
        assert_eq!(capture.take_request(), Some(first.id));
        assert_eq!(capture.take_request(), None);
        first.request();
        let old_id = first.id;
        drop(first);
        let next = capture.subscribe().unwrap();
        assert_ne!(old_id, next.id);
        assert_eq!(capture.take_request(), None);
        next.request();
        assert_eq!(capture.take_request(), Some(next.id));
    }
}

#[derive(Serialize)]
pub struct DebugTimings {
    pub window_blocks: usize,
    pub last_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub index_ms: Option<f64>,
    pub resample_ms: Option<f64>,
    pub deadline_misses: u64,
    pub input_dropped_ms: Option<f64>,
    pub stream_dropped_ms: Option<f64>,
    pub stages: Option<DebugStages>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct DebugStages {
    pub noise_gate_ms: Option<f64>,
    pub hubert_ms: Option<f64>,
    pub f0_ms: Option<f64>,
    pub synth_ms: Option<f64>,
}

pub struct DebugPerformanceProbe(pub(crate) Arc<AtomicUsize>);

impl Drop for DebugPerformanceProbe {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
pub struct DebugQueues {
    pub device_input_ms: Option<f64>,
    pub stream_input_ms: Option<f64>,
    pub device_output_ms: Option<f64>,
    pub input_dropped_ms: Option<f64>,
    pub stream_dropped_ms: Option<f64>,
    pub device_input_overruns: Option<u64>,
    pub device_output_underruns: Option<u64>,
    pub monitor_underruns: Option<u64>,
    pub monitor_overruns: Option<u64>,
    pub device_input: Option<DebugRingOccupancy>,
    pub device_output: Option<DebugRingOccupancy>,
}

#[derive(Serialize)]
pub struct DebugRingOccupancy {
    pub frames: usize,
    pub capacity_frames: usize,
    pub sample_rate: u32,
}
