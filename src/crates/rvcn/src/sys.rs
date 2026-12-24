//! rvcn.h (src/engines/rvc/include/rvcn/rvcn.h、ABI 5) の宣言をそのまま写したもの。
//! 通常は [`crate::Engine`] (コア API) を使う。ここには、コア API ではない窓単位の低レベル API (`rvcn_create` /
//! `rvcn_process_window` など。計測・検証用) の宣言も含まれる。
#![allow(non_camel_case_types)]
use std::ffi::c_char;

pub const RVCN_ABI_VERSION: i32 = 5;
pub const RVCN_OK: i32 = 0;
pub const RVCN_ERR_ARG: i32 = -1;
pub const RVCN_ERR_LOAD: i32 = -2;
pub const RVCN_ERR_RUNTIME: i32 = -3;
pub const RVCN_ERR_UNSUPPORTED: i32 = -4;
pub const RVCN_ERR_GPU: i32 = -5;
pub const RVCN_F0_ROLLING: i32 = 0;
pub const RVCN_F0_FULL: i32 = 1;
pub const RVCN_BACKEND_COUNT: i32 = 4;

#[repr(C)]
pub struct rvcn_engine {
    _private: [u8; 0],
}
#[repr(C)]
pub struct rvcn_stream {
    _private: [u8; 0],
}

#[repr(C)]
pub struct rvcn_config {
    pub struct_size: u32,
    pub synth_path: *const c_char,
    pub hubert_path: *const c_char,
    pub rmvpe_path: *const c_char,
    pub window_samples: i32,
    pub block_samples: i32,
    pub skip_head_frames: i32,
    pub f0_mode: i32,
    pub threads: i32,
    pub cpus: *const i32,
    pub n_cpus: i32,
    pub spin_us: i32,
    pub speaker: i32,
    pub pitch_semitones: f32,
    pub fp16_storage: u32,
    pub seed: u64,
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_info {
    pub sample_rate: i32,
    pub out_samples: i32,
    pub frames: i32,
    pub hubert_frames: i32,
    pub f0_samples: i32,
    pub n_speakers: i32,
    pub arena_bytes: u64,
    pub load_ms_hubert: f64,
    pub load_ms_rmvpe: f64,
    pub load_ms_synth: f64,
    pub has_f0: i32,
    pub samples_per_frame: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_times {
    pub hubert_ms: f64,
    pub f0_ms: f64,
    pub synth_ms: f64,
    pub total_ms: f64,
    pub calls: u64,
}

#[repr(C)]
pub struct rvcn_stream_config {
    pub struct_size: u32,
    pub backend: i32,
    pub synth_path: *const c_char,
    pub hubert_path: *const c_char,
    pub rmvpe_path: *const c_char,
    pub cache_dir: *const c_char,
    pub in_sample_rate: i32,
    pub out_sample_rate: i32,
    pub chunk_sec: f64,
    pub context_sec: f64,
    pub crossfade_sec: f64,
    pub sola_sec: f64,
    pub pitch_shift: f32,
    pub speaker_id: i32,
    pub index_path: *const c_char,
    pub index_ratio: f32,
    pub protect: f32,
    pub f0_mode: i32,
    pub precision: i32,
    pub device: i32,
    pub threads: i32,
    pub cpus: *const i32,
    pub n_cpus: i32,
    pub spin_us: i32,
    pub seed: u64,
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_index_info {
    pub vectors: i64,
    pub lists: i64,
    pub nprobe: i64,
    pub memory_bytes: i64,
}

pub enum rvcn_index_explorer {}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct rvcn_index_point {
    pub row: u64,
    pub id: i64,
    pub list: u32,
    pub list_size: u32,
    pub position: [f32; 3],
    pub centroid: [f32; 3],
}

#[repr(C)]
#[derive(Default)]
pub struct rvcn_index_view {
    pub index: rvcn_index_info,
    pub point_count: u32,
    pub max_list: u32,
    pub populated_lists: u32,
    pub dimension: u32,
    pub neighbors: u32,
    pub seed: u32,
    pub load_ms: f64,
    pub projection_ms: f64,
    pub explained: [f32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct rvcn_index_neighbor {
    pub point: rvcn_index_point,
    pub distance_squared: f32,
    pub weight: f32,
}

#[repr(C)]
#[derive(Debug, Default)]
pub struct rvcn_index_selection {
    pub query: rvcn_index_point,
    pub hits: [rvcn_index_neighbor; 8],
    pub hit_count: u32,
    pub weighted: [f32; 3],
    pub search_ms: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct rvcn_stream_info {
    pub backend: i32,
    pub model_sample_rate: i32,
    pub in_sample_rate: i32,
    pub out_sample_rate: i32,
    pub has_f0: i32,
    pub n_speakers: i32,
    pub speaker_needs_rebuild: i32,
    pub window_samples: i32,
    pub chunk_in_samples: i32,
    pub chunk_out_samples: i32,
    pub chunk_sec: f64,
    pub context_sec: f64,
    pub crossfade_sec: f64,
    pub sola_sec: f64,
    pub latency_sec: f64,
    pub resample_delay_in_sec: f64,
    pub resample_delay_out_sec: f64,
    pub build_ms: f64,
    pub description: [c_char; 192],
    pub index_loaded: i32,
    pub index_queries: i32,
    pub index_vectors: i64,
    pub index_lists: i64,
    pub index_bytes: i64,
    pub index_load_ms: f64,
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_stream_position {
    pub input_samples: i64,
    pub output_samples: i64,
    pub chunks: i64,
    pub input_end: i64,
    pub buffered_input: i64,
    pub pending_output: i64,
}

pub const RVCN_F0_SNAPSHOT_MAX_FRAMES: usize = 128;

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_f0_frame {
    pub rmvpe_hz: f32,
    pub conditioning_hz: f32,
    pub coarse_pitch: i32,
}

#[repr(C)]
#[derive(Clone, Debug)]
pub struct rvcn_f0_snapshot {
    pub struct_size: u32,
    pub frame_count: u32,
    pub sample_rate: u32,
    pub hop_samples: u32,
    pub chunk: i64,
    pub rmvpe_first_sample: i64,
    pub conditioning_first_sample: i64,
    pub synth_tail_first_sample: i64,
    pub frames: [rvcn_f0_frame; RVCN_F0_SNAPSHOT_MAX_FRAMES],
}

impl Default for rvcn_f0_snapshot {
    fn default() -> Self {
        Self {
            struct_size: std::mem::size_of::<Self>() as u32,
            frame_count: 0,
            sample_rate: 0,
            hop_samples: 0,
            chunk: 0,
            rmvpe_first_sample: 0,
            conditioning_first_sample: 0,
            synth_tail_first_sample: 0,
            frames: [rvcn_f0_frame::default(); RVCN_F0_SNAPSHOT_MAX_FRAMES],
        }
    }
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_quality {
    pub struct_size: u32,
    pub unvoiced_f0: i32,
    pub coherent: i32,
    pub steady_sola: i32,
    pub adaptive_index: f32,
}

pub const RVCN_QUALITY_SNAPSHOT_MAX_FRAMES: usize = 128;

#[repr(C)]
#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct rvcn_quality_frame {
    pub index_distance: f32,
    pub index_confidence: f32,
    pub index_ratio: f32,
    pub protect: f32,
}

#[repr(C)]
#[derive(Clone, Debug)]
pub struct rvcn_quality_snapshot {
    pub struct_size: u32,
    pub frame_count: u32,
    pub hop_samples: u32,
    pub sola_score: f32,
    pub sola_offset_ms: f32,
    pub reserved: f32,
    pub chunk: i64,
    pub first_sample: i64,
    pub sola_ms: f64,
    pub loudness_ms: f64,
    pub frames: [rvcn_quality_frame; RVCN_QUALITY_SNAPSHOT_MAX_FRAMES],
}

impl Default for rvcn_quality_snapshot {
    fn default() -> Self {
        Self {
            struct_size: std::mem::size_of::<Self>() as u32,
            frame_count: 0,
            hop_samples: 0,
            sola_score: 0.0,
            sola_offset_ms: 0.0,
            reserved: 0.0,
            chunk: 0,
            first_sample: 0,
            sola_ms: 0.0,
            loudness_ms: 0.0,
            frames: [rvcn_quality_frame::default(); RVCN_QUALITY_SNAPSHOT_MAX_FRAMES],
        }
    }
}

unsafe extern "C" {
    pub fn rvcn_abi_version() -> i32;
    pub fn rvcn_last_error(e: *const rvcn_engine) -> *const c_char;

    pub fn rvcn_config_init(cfg: *mut rvcn_config);
    pub fn rvcn_create(cfg: *const rvcn_config, out: *mut *mut rvcn_engine) -> i32;
    pub fn rvcn_destroy(e: *mut rvcn_engine);
    pub fn rvcn_get_info(e: *const rvcn_engine, info: *mut rvcn_info) -> i32;
    pub fn rvcn_process_window(
        e: *mut rvcn_engine,
        window: *const f32,
        out: *mut f32,
        cap: i32,
    ) -> i32;
    pub fn rvcn_process_block(
        e: *mut rvcn_engine,
        block: *const f32,
        out: *mut f32,
        cap: i32,
    ) -> i32;
    pub fn rvcn_reset(e: *mut rvcn_engine) -> i32;
    pub fn rvcn_set_pitch(e: *mut rvcn_engine, semitones: f32) -> i32;
    pub fn rvcn_set_speaker(e: *mut rvcn_engine, speaker: i32) -> i32;
    pub fn rvcn_get_times(e: *const rvcn_engine, t: *mut rvcn_times) -> i32;

    pub fn rvcn_stream_config_init(cfg: *mut rvcn_stream_config);
    pub fn rvcn_stream_create(cfg: *const rvcn_stream_config, out: *mut *mut rvcn_stream) -> i32;
    pub fn rvcn_stream_destroy(s: *mut rvcn_stream);
    pub fn rvcn_stream_get_info(s: *const rvcn_stream, info: *mut rvcn_stream_info) -> i32;
    pub fn rvcn_stream_process(
        s: *mut rvcn_stream,
        input: *const f32,
        n_in: i32,
        out: *mut f32,
        cap: i32,
        n_out: *mut i32,
    ) -> i32;
    pub fn rvcn_stream_flush(s: *mut rvcn_stream, out: *mut f32, cap: i32, n_out: *mut i32) -> i32;
    pub fn rvcn_stream_process_features(
        s: *mut rvcn_stream,
        raw: *const f32,
        hubert: *const f32,
        n_in: i32,
        out: *mut f32,
        cap: i32,
        n_out: *mut i32,
    ) -> i32;
    pub fn rvcn_stream_flush_step(s: *mut rvcn_stream, done: *mut i32) -> i32;
    pub fn rvcn_stream_output_bound(s: *const rvcn_stream, n_in: i64) -> i64;
    pub fn rvcn_stream_get_position(s: *const rvcn_stream, pos: *mut rvcn_stream_position) -> i32;
    pub fn rvcn_stream_get_f0_snapshot(
        s: *const rvcn_stream,
        snapshot: *mut rvcn_f0_snapshot,
    ) -> i32;
    pub fn rvcn_stream_reset(s: *mut rvcn_stream) -> i32;
    pub fn rvcn_stream_set_sample_rates(
        s: *mut rvcn_stream,
        in_sample_rate: i32,
        out_sample_rate: i32,
    ) -> i32;
    pub fn rvcn_stream_set_pitch_shift(s: *mut rvcn_stream, semitones: f32) -> i32;
    pub fn rvcn_stream_set_speaker_id(s: *mut rvcn_stream, speaker_id: i32) -> i32;
    pub fn rvcn_stream_get_times(s: *const rvcn_stream, t: *mut rvcn_times) -> i32;
    pub fn rvcn_stream_set_index(s: *mut rvcn_stream, index_ratio: f32, protect: f32) -> i32;
    pub fn rvcn_stream_set_loudness_follow(s: *mut rvcn_stream, amount: f32) -> i32;
    pub fn rvcn_stream_set_quality(s: *mut rvcn_stream, quality: *const rvcn_quality) -> i32;
    pub fn rvcn_stream_get_quality_snapshot(
        s: *const rvcn_stream,
        snapshot: *mut rvcn_quality_snapshot,
    ) -> i32;
    pub fn rvcn_stream_index_ms(s: *const rvcn_stream) -> f64;
    pub fn rvcn_stream_resample_ms(s: *const rvcn_stream) -> f64;
    pub fn rvcn_probe_index(index_path: *const c_char, info: *mut rvcn_index_info) -> i32;
    pub fn rvcn_index_explorer_create(
        path: *const c_char,
        samples: u32,
        seed: u32,
        out: *mut *mut rvcn_index_explorer,
    ) -> i32;
    pub fn rvcn_index_explorer_destroy(explorer: *mut rvcn_index_explorer);
    pub fn rvcn_index_explorer_view(
        explorer: *const rvcn_index_explorer,
        view: *mut rvcn_index_view,
        points: *mut rvcn_index_point,
        capacity: u32,
    ) -> i32;
    pub fn rvcn_index_explorer_select(
        explorer: *mut rvcn_index_explorer,
        row: u64,
        use_centroid: u8,
        selection: *mut rvcn_index_selection,
    ) -> i32;
    pub fn rvcn_index_explorer_basis(
        explorer: *const rvcn_index_explorer,
        mean: *mut f32,
        axes: *mut f32,
    ) -> i32;
    pub fn rvcn_index_explorer_rows(
        explorer: *const rvcn_index_explorer,
        first: u64,
        count: u32,
        ids: *mut i64,
        xyz: *mut f32,
    ) -> i32;
    pub fn rvcn_stream_get_feature_snapshot(
        s: *const rvcn_stream,
        out: *mut super::FeatureSnapshot,
    ) -> i32;
    pub fn rvcn_stream_arm_layer(s: *mut rvcn_stream, layer: i32, sample_16k: i64) -> i32;
    pub fn rvcn_stream_get_layer(s: *const rvcn_stream, out: *mut super::LayerSnapshot) -> i32;

    pub fn rvcn_backend_name(backend: i32) -> *const c_char;
    pub fn rvcn_backend_status(backend: i32, reason: *mut c_char, reason_size: usize) -> i32;
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct rvcn_model_info {
    pub sample_rate: i32,
    pub has_f0: i32,
    pub n_speakers: i32,
    pub reserved: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct rvcn_gpu_info {
    pub device: i32,
    pub duplicate_of: i32,
    pub usable: i32,
    pub automatic: i32,
    pub vendor_id: u32,
    pub reserved: u32,
    pub dedicated_bytes: u64,
    pub name: [c_char; 128],
    pub reason: [c_char; 256],
}

impl rvcn_gpu_info {
    pub(crate) const EMPTY: rvcn_gpu_info = rvcn_gpu_info {
        device: 0,
        duplicate_of: -1,
        usable: 0,
        automatic: 0,
        vendor_id: 0,
        reserved: 0,
        dedicated_bytes: 0,
        name: [0; 128],
        reason: [0; 256],
    };
}

unsafe extern "C" {
    pub fn rvcn_probe_model(synth_path: *const c_char, info: *mut rvcn_model_info) -> i32;
    pub fn rvcn_probe_gpus(
        backend: i32,
        list: *mut rvcn_gpu_info,
        capacity: i32,
        count: *mut i32,
    ) -> i32;
}
