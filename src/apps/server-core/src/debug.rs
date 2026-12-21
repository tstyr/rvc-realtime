//! Read-only snapshots of the active conversion. A consumer samples these outside the audio worker.
use crate::service::{InputKind, OutputKind};
use crate::{EngineStatus, SettingsView};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DebugChannel {
    Performance,
    Buffers,
}

#[derive(Serialize)]
pub struct DebugContext {
    pub engine: EngineStatus,
    pub settings: SettingsView,
    pub index_revision: Option<u64>,
    pub stream_generation: u64,
    pub input: InputKind,
    pub output: OutputKind,
    pub(crate) generation: u64,
    #[serde(skip)]
    pub(crate) audio_session: Option<u64>,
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
    pub resample_ms: f64,
    pub deadline_misses: u64,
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
}
