import type { EngineStatus, InputKind, OutputKind, Settings } from "./types";

export type DebugChannel = "performance" | "buffers" | "pitch";

export interface DebugCapabilities {
  schema_version: number;
  channels: DebugChannel[];
  sample_interval_ms: number;
  session_limit_ms: number;
  replay?: boolean;
  replay_f0?: boolean;
  index_explorer?: boolean;
  replay_features?: boolean;
  replay_formant?: boolean;
  replay_processed_wave?: boolean;
  replay_window?: boolean;
  replay_quality?: boolean;
  live_waves?: boolean;
  live_workspace?: { version: number; modules: string[] };
  replay_layers?: Partial<Record<"cpu" | "directml", number[]>>;
}

export interface ReplayOptions {
  model_id?: string;
  backend?: "cpu" | "directml";
  pitch_shift?: number;
  index_ratio?: number;
  protect?: number;
  chunk_sec?: number;
  context_sec?: number;
  formant_shift?: number;
  coherent_chunks?: boolean;
  steady_sola?: boolean;
  unvoiced_f0?: boolean;
  adaptive_index?: number;
  capture_quality?: boolean;
  capture_f0?: boolean;
  capture_features?: boolean;
  capture_layer?: { layer: number; at_ms: number };
  capture_processed?: boolean;
}

export interface ReplayLayer {
  layer: number;
  dtype: "float32";
  shape: [number, number];
  sampled_shape: [number, number];
  first_sample: number;
  chunk: number;
  hop_samples: number;
  finite: number;
  nan: number;
  infinite: number;
  minimum: number | null;
  maximum: number | null;
  mean: number | null;
  stddev: number | null;
  norm: number | null;
  capture_ms: number;
  histogram: number[];
  values: (number | null)[];
}

export interface ReplayFeatureFrame {
  sample: number;
  source_sample: number;
  input: number[];
  mixed: number[] | null;
  protected: number[] | null;
  hits: [id: number, squaredL2: number, weight: number][];
  index_ms: number | null;
}

export interface ReplayF0Trace {
  schema_version: 1;
  kind: "replay_f0";
  sample_rate: 16000;
  hop_samples: 160;
  wave_sample_rate: number;
  input_frames: number;
  output_frames: number;
  latency_samples: number;
  pitch_shift: number;
  captured_chunks: number;
  frames: [raw: number | null, conditioning: number | null, coarse: number | null][];
}

export interface ReplayQualityChunk {
  /** 16 kHz の入力での、チャンクの終わりの位置。 */
  sample: number;
  sola_score: number;
  sola_offset_ms: number;
  total_ms: number;
  index_ms: number;
  sola_ms: number;
  loudness_ms: number;
  resample_ms: number;
}

export interface ReplayQualityTrace {
  schema_version: 1;
  hop_samples: number;
  chunks: ReplayQualityChunk[];
  /** 10 ms ごと。index を使わない試行では空。 */
  index: ([distance: number, confidence: number, share: number, protect: number] | null)[];
}

export interface ReplayManifest {
  schema_version: number;
  version?: string;
  commit?: string | null;
  seed?: number;
  backend: "cpu" | "directml";
  description: string;
  settings: Settings;
  has_f0: boolean;
  index_revision: number | null;
  input_pcm_sha256: string;
  model_sha256: string;
  feature_extractor_sha256?: string;
  index_sha256?: string | null;
  sample_rate: number;
  input_frames: number;
  output_frames: number;
  latency_samples: number;
  elapsed_ms: number;
  process_ms: number;
  build_ms: number;
  formant_ms?: number;
  formant_shift?: number;
  chunks: number;
}

export type ReplayMessage =
  | { type: "progress"; progress: { input_frames: number; processed_frames: number; engine_ready: boolean } }
  | {
      type: "result";
      manifest: ReplayManifest;
      f0_trace?: ReplayF0Trace | null;
      quality?: ReplayQualityTrace | null;
      features?: ReplayFeatureFrame[];
      layer?: ReplayLayer | null;
      processed_wave?: boolean;
    }
  | { type: "error"; code: string };

export interface DebugContext {
  engine: EngineStatus;
  settings: Settings;
  index_revision: number | null;
  stream_generation: number;
  first_block?: number;
  input: InputKind;
  output: OutputKind;
}

export interface DebugTimings {
  window_blocks: number;
  last_ms: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  index_ms: number | null;
  resample_ms: number | null;
  deadline_misses: number;
  input_dropped_ms?: number | null;
  stream_dropped_ms?: number | null;
  stages?: {
    noise_gate_ms: number | null;
    hubert_ms: number | null;
    f0_ms: number | null;
    synth_ms: number | null;
  } | null;
}

export interface DebugRingOccupancy {
  frames: number;
  capacity_frames: number;
  sample_rate: number;
}

export interface DebugQueues {
  device_input_ms: number | null;
  stream_input_ms: number | null;
  device_output_ms: number | null;
  input_dropped_ms: number | null;
  stream_dropped_ms: number | null;
  device_input_overruns: number | null;
  device_output_underruns: number | null;
  monitor_underruns: number | null;
  monitor_overruns: number | null;
  device_input?: DebugRingOccupancy | null;
  device_output?: DebugRingOccupancy | null;
}

export interface DebugPitchSnapshot {
  chunk: number;
  sample_rate: number;
  hop_samples: number;
  rmvpe_first_sample: number;
  conditioning_first_sample: number;
  synth_tail_first_sample: number;
  frames: [rmvpeHz: number, conditioningHz: number, coarsePitch: number][];
}

export interface DebugSample {
  type: "sample";
  session_id: number;
  elapsed_ms: number;
  unsampled_blocks: number;
  snapshot: { block_id: number } & (
    | { channel: "performance"; timings: DebugTimings | null }
    | { channel: "buffers"; queues: DebugQueues }
    | { channel: "pitch"; pitch: DebugPitchSnapshot | null }
  );
}

export type DebugMessage =
  | {
      type: "started";
      schema_version: number;
      session_id: number;
      channel: DebugChannel;
      context: DebugContext;
    }
  | DebugSample
  | { type: "stopped"; session_id: number; reason: "session_limit" | "stream_changed" };
