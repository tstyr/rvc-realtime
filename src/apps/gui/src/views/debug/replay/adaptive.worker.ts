/// <reference lib="webworker" />
import type { ReplayFeatureFrame, ReplayManifest } from "../../../api/debug";
import { alignedOutput, pitchError } from "../acoustics/alignment";
import { pitchTrack, waveformLevels, type PitchTrack } from "../acoustics/analysis";
import { decodeWave, downsample, MAX_WAV_BYTES, replaySampleRate, type Wave } from "../acoustics/wav";
import { quantile, type TrialWindow } from "./adaptiveMetrics";

const worker = self as unknown as DedicatedWorkerGlobalScope;
type MeasureManifest = Pick<
  ReplayManifest,
  "latency_samples" | "sample_rate" | "input_frames" | "process_ms" | "formant_ms"
>;
export type AdaptiveSource = "calibration" | "holdout";
type PreparedPcm = { rate: number; pcm: ArrayBuffer };
export type AdaptiveWorkerRequest =
  | { file: File; holdout?: File }
  | {
      source: AdaptiveSource;
      wav: Blob;
      manifest: MeasureManifest;
      pitch: number;
      hits: { sample: number; hits: ReplayFeatureFrame["hits"] }[];
    };
export type AdaptiveWorkerReply =
  | { calibration: PreparedPcm; holdout: PreparedPcm | null }
  | { window: TrialWindow; splitHoldout: TrialWindow | null; rtf: number }
  | { error: "wave" | "input" | "measure" | "duplicate" };

const references: Partial<Record<AdaptiveSource, PitchTrack>> = {};
const pitchView = (wave: Wave) => pitchTrack(downsample(wave, Math.min(12_000, wave.rate)), false);

async function readInput(file: File) {
  if (file.size > MAX_WAV_BYTES) throw new Error("WAV data limit");
  return decodeWave(await file.arrayBuffer());
}

function prepareSource(wave: Wave, rate: number, splitRecording: boolean) {
  const source = downsample(wave, rate);
  const pcm = new ArrayBuffer(4 * source.samples.length);
  const view = new DataView(pcm);
  for (let i = 0; i < source.samples.length; i++) {
    const value = Math.max(-1, Math.min(1, source.samples[i]!));
    source.samples[i] = value;
    view.setFloat32(4 * i, value, true);
  }
  const reference = pitchView(source);
  const split = splitRecording ? Math.floor((source.samples.length * 2) / 3) : source.samples.length;
  const inputVoiced = (values: Float32Array) => values.reduce((n, hz) => n + Number(hz > 0), 0);
  const cut = splitRecording ? Math.floor((reference.f0_hz.length * 2) / 3) : reference.f0_hz.length;
  if (
    source.samples.length < 4 * source.rate ||
    waveformLevels({ ...source, samples: source.samples.subarray(0, split) }).rms_dbfs < -55 ||
    inputVoiced(reference.f0_hz.subarray(0, cut)) < 30 ||
    (splitRecording &&
      (waveformLevels({ ...source, samples: source.samples.subarray(split) }).rms_dbfs < -55 ||
        inputVoiced(reference.f0_hz.subarray(cut)) < 20))
  ) {
    return null;
  }
  return { reference, prepared: { rate, pcm } };
}

async function prepare(file: File, holdout?: File) {
  const [primary, other] = await Promise.all([readInput(file), holdout ? readInput(holdout) : null]);
  const rate = Math.min(
    48_000,
    replaySampleRate(primary.rate),
    other ? replaySampleRate(other.rate) : 48_000,
  );
  const calibration = prepareSource(primary, rate, !other);
  const validation = other ? prepareSource(other, rate, false) : null;
  if (!calibration || (other && !validation)) {
    worker.postMessage({ error: "input" } satisfies AdaptiveWorkerReply);
    return;
  }
  references.calibration = calibration.reference;
  if (validation) {
    const a = new Uint32Array(calibration.prepared.pcm);
    const b = new Uint32Array(validation.prepared.pcm);
    if (a.length === b.length && a.every((value, index) => value === b[index])) {
      worker.postMessage({ error: "duplicate" } satisfies AdaptiveWorkerReply);
      return;
    }
    references.holdout = validation.reference;
  }
  const reply = { calibration: calibration.prepared, holdout: validation?.prepared ?? null };
  const transfer = reply.holdout ? [reply.calibration.pcm, reply.holdout.pcm] : [reply.calibration.pcm];
  worker.postMessage(reply satisfies AdaptiveWorkerReply, transfer);
}

async function measure({
  source,
  wav,
  manifest,
  pitch,
  hits,
}: Extract<AdaptiveWorkerRequest, { wav: Blob }>) {
  const reference = references[source];
  if (!reference) throw new Error("Adaptive input is missing");
  // The replay WAV adds the engine's nominal delay to the source duration.
  const output = decodeWave(await wav.arrayBuffer(), 35);
  const delay = manifest.latency_samples;
  if (output.rate !== manifest.sample_rate || output.samples.length !== manifest.input_frames + delay) {
    throw new Error("Adaptive output does not match the source timeline");
  }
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
  const splitRecording = !references.holdout;
  const measurement = {
    window: window(0.15, (splitRecording ? split : duration) - 0.15),
    splitHoldout: splitRecording ? window(split + 0.15, duration - 0.15) : null,
    rtf: (manifest.process_ms + (manifest.formant_ms ?? 0)) / (duration * 1000),
  };
  worker.postMessage(measurement satisfies AdaptiveWorkerReply);
}

worker.onmessage = async ({ data }: MessageEvent<AdaptiveWorkerRequest>) => {
  try {
    if ("file" in data) await prepare(data.file, data.holdout);
    else await measure(data);
  } catch {
    worker.postMessage({ error: "file" in data ? "wave" : "measure" } satisfies AdaptiveWorkerReply);
  }
};
