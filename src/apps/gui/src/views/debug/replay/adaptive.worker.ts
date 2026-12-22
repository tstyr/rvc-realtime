/// <reference lib="webworker" />
import type { ReplayFeatureFrame, ReplayManifest } from "../../../api/debug";
import { alignedOutput, pitchError } from "../acoustics/alignment";
import { pitchTrack, waveformLevels, type PitchTrack } from "../acoustics/analysis";
import { decodeWave, downsample, MAX_WAV_BYTES, replaySampleRate, type Wave } from "../acoustics/wav";
import { quantile, type TrialMetrics, type TrialWindow } from "./adaptiveMetrics";

const worker = self as unknown as DedicatedWorkerGlobalScope;
type MeasureManifest = Pick<
  ReplayManifest,
  | "latency_samples"
  | "sample_rate"
  | "input_frames"
  | "process_ms"
  | "formant_ms"
  | "formant_shift"
  | "has_f0"
>;
export type AdaptiveWorkerRequest =
  | { file: File }
  | {
      wav: Blob;
      manifest: MeasureManifest;
      pitch: number;
      hits: { sample: number; hits: ReplayFeatureFrame["hits"] }[];
    };
export type AdaptiveWorkerReply =
  { rate: number; pcm: ArrayBuffer } | { metrics: TrialMetrics } | { error: "wave" | "input" | "measure" };

let source: Wave | null = null;
let reference: PitchTrack | null = null;
const pitchView = (wave: Wave) => pitchTrack(downsample(wave, Math.min(12_000, wave.rate)), false);

async function prepare(file: File) {
  if (file.size > MAX_WAV_BYTES) throw new Error("WAV data limit");
  const decoded = decodeWave(await file.arrayBuffer());
  source = downsample(decoded, Math.min(48_000, replaySampleRate(decoded.rate)));
  reference = pitchView(source);
  const split = Math.floor((source.samples.length * 2) / 3);
  const inputVoiced = (values: Float32Array) => values.reduce((n, hz) => n + Number(hz > 0), 0);
  const cut = Math.floor((reference.f0_hz.length * 2) / 3);
  if (
    source.samples.length < 4 * source.rate ||
    waveformLevels({ ...source, samples: source.samples.subarray(0, split) }).rms_dbfs < -55 ||
    waveformLevels({ ...source, samples: source.samples.subarray(split) }).rms_dbfs < -55 ||
    inputVoiced(reference.f0_hz.subarray(0, cut)) < 30 ||
    inputVoiced(reference.f0_hz.subarray(cut)) < 20
  ) {
    worker.postMessage({ error: "input" } satisfies AdaptiveWorkerReply);
    return;
  }
  const pcm = new ArrayBuffer(4 * source.samples.length);
  const view = new DataView(pcm);
  for (let i = 0; i < source.samples.length; i++) {
    view.setFloat32(4 * i, Math.max(-1, Math.min(1, source.samples[i]!)), true);
  }
  worker.postMessage({ rate: source.rate, pcm } satisfies AdaptiveWorkerReply, [pcm]);
}

async function measure({ wav, manifest, pitch, hits }: Extract<AdaptiveWorkerRequest, { wav: Blob }>) {
  if (!source || !reference) throw new Error("Adaptive input is missing");
  // The replay WAV adds the engine's nominal delay to the source duration.
  const output = decodeWave(await wav.arrayBuffer(), 35);
  const delay = manifest.latency_samples;
  const aligned = alignedOutput(reference, pitchView(output), (1000 * delay) / output.rate);
  const duration = manifest.input_frames / manifest.sample_rate;
  const split = (duration * 2) / 3;
  const sourcePitch = reference;
  const window = (start: number, end: number): TrialWindow => {
    const a = Math.ceil((start * 1000) / sourcePitch.hop_ms);
    const b = Math.min(sourcePitch.f0_hz.length, Math.floor((end * 1000) / sourcePitch.hop_ms));
    const quality = pitchError(sourcePitch.f0_hz.subarray(a, b), aligned.subarray(a, b), pitch);
    const samples = output.samples.subarray(
      delay + Math.round(start * output.rate),
      delay + Math.round(end * output.rate),
    );
    const levels = waveformLevels({ ...output, samples });
    const distances: number[] = [];
    const weights: number[] = [];
    for (const { sample, hits: row } of hits) {
      const time = sample / 16000;
      const frame = Math.round((time * 1000 - sourcePitch.window_ms * 0.5) / sourcePitch.hop_ms);
      if (time < start || time >= end || !(sourcePitch.f0_hz[frame]! > 0) || !row.length) continue;
      distances.push(Math.min(...row.map((hit) => hit[1])));
      weights.push(Math.max(...row.map((hit) => hit[2])));
    }
    return {
      distance: quantile(distances, 0.5),
      distance90: quantile(distances, 0.9),
      hits: distances.length,
      weight: quantile(weights, 0.5),
      p95: quality.p95,
      voicing: quality.voicingAgreement,
      voiced: quality.voiced,
      rms: levels.rms_dbfs,
      clip: levels.clipped_frames / samples.length,
    };
  };
  const metrics = {
    shift: manifest.formant_shift ?? 0,
    calibration: window(0.15, split - 0.15),
    holdout: window(split + 0.15, duration - 0.15),
    rtf: (manifest.process_ms + (manifest.formant_ms ?? 0)) / (duration * 1000),
  };
  worker.postMessage({ metrics } satisfies AdaptiveWorkerReply);
}

worker.onmessage = async ({ data }: MessageEvent<AdaptiveWorkerRequest>) => {
  try {
    if ("file" in data) await prepare(data.file);
    else await measure(data);
  } catch {
    worker.postMessage({ error: "file" in data ? "wave" : "measure" } satisfies AdaptiveWorkerReply);
  }
};
