import type { DebugPitchSnapshot, ReplayF0Trace } from "../../../api/debug";
import type { PitchTrack } from "./analysis";
import type { Wave } from "./wav";

export const MAX_LAG_MS = 1000;
export const MAX_TRACE_BYTES = 8 * 1024 * 1024;
const HOP_MS = 10;

export interface Alignment {
  lagMs: number;
  correlation: number;
  separation: number;
  reliable: boolean;
}

function envelope({ rate, samples }: Wave) {
  const frames = Math.max(0, Math.floor((samples.length * 1000) / (rate * HOP_MS)) - 1);
  return Float64Array.from({ length: frames }, (_, frame) => {
    const start = Math.round((frame * HOP_MS * rate) / 1000);
    const end = Math.round(((frame + 2) * HOP_MS * rate) / 1000);
    let power = 0;
    for (let i = start; i < end; i++) power += samples[i]! ** 2;
    return Math.max(-60, 10 * Math.log10(power / (end - start)));
  });
}

/** Positive lag means the output event appears later in its WAV. */
export function estimateAlignment(input: Wave, output: Wave): Alignment | null {
  const a = envelope(input);
  const b = envelope(output);
  const minOverlap = Math.max(50, Math.ceil((2 * Math.min(a.length, b.length)) / 3));
  const maxLag = MAX_LAG_MS / HOP_MS;
  const candidates: { lag: number; score: number }[] = [];
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const from = Math.max(0, -lag);
    const to = Math.min(a.length, b.length - lag);
    const n = to - from;
    if (n < minOverlap) continue;
    let sa = 0;
    let sb = 0;
    let aa = 0;
    let bb = 0;
    let ab = 0;
    for (let i = from; i < to; i++) {
      const x = a[i]!;
      const y = b[i + lag]!;
      sa += x;
      sb += y;
      aa += x * x;
      bb += y * y;
      ab += x * y;
    }
    const va = aa - (sa * sa) / n;
    const vb = bb - (sb * sb) / n;
    if (Math.min(va, vb) < 4 * n) continue;
    const score = Math.max(-1, Math.min(1, (ab - (sa * sb) / n) / Math.sqrt(va * vb)));
    candidates.push({ lag, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;
  const other = candidates.find(({ lag }) => Math.abs(lag - best.lag) >= 8);
  const separation = Math.max(0, best.score - (other?.score ?? best.score));
  return {
    lagMs: best.lag * HOP_MS,
    correlation: best.score,
    separation,
    reliable: Math.abs(best.lag) < maxLag && best.score >= 0.65 && separation >= 0.08,
  };
}

export type PitchCapture = { shift: number } & (
  { windows: DebugPitchSnapshot[]; replay?: never } | { replay: ReplayF0Trace }
);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function hz(value: unknown, maximum = 10_000): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum;
}

// The synthesis condition can exceed the RMVPE estimate by 48 semitones (16×).
const MAX_CONDITION_HZ = 40_000;

function decodeReplayCapture(file: Record<string, unknown>): PitchCapture {
  const rate = file.wave_sample_rate;
  const input = file.input_frames;
  const latency = file.latency_samples;
  const shift = file.pitch_shift;
  const chunks = file.captured_chunks;
  if (
    file.schema_version !== 1 ||
    file.sample_rate !== 16000 ||
    file.hop_samples !== 160 ||
    !integer(rate) ||
    rate < 8000 ||
    rate > 192000 ||
    rate % 100 !== 0 ||
    !integer(input) ||
    input < 1 ||
    input > 30 * rate ||
    !integer(latency) ||
    latency < 0 ||
    latency > rate ||
    file.output_frames !== input + latency ||
    typeof shift !== "number" ||
    !Number.isFinite(shift) ||
    Math.abs(shift) > 48 ||
    !integer(chunks) ||
    chunks < 1 ||
    chunks > 3200 ||
    !Array.isArray(file.frames) ||
    file.frames.length !== Math.ceil((input * 100) / rate)
  )
    throw new Error("Invalid replay F0 capture");
  const frames = file.frames.map((frame): ReplayF0Trace["frames"][number] => {
    if (
      !Array.isArray(frame) ||
      frame.length !== 3 ||
      !(frame[0] === null || hz(frame[0])) ||
      !(
        (frame[1] === null && frame[2] === null) ||
        (hz(frame[1], MAX_CONDITION_HZ) && integer(frame[2]) && frame[2] >= 0 && frame[2] <= 255)
      )
    )
      throw new Error("Invalid replay F0 frame");
    return [frame[0], frame[1], frame[2]];
  });
  return {
    shift,
    replay: {
      kind: "replay_f0",
      schema_version: 1,
      sample_rate: 16000,
      hop_samples: 160,
      wave_sample_rate: rate,
      input_frames: input,
      output_frames: input + latency,
      latency_samples: latency,
      pitch_shift: shift,
      captured_chunks: chunks,
      frames,
    },
  };
}

export function decodePitchCapture(bytes: ArrayBuffer): PitchCapture {
  if (bytes.byteLength > MAX_TRACE_BYTES) throw new Error("F0 capture history limit");
  const file = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (file?.kind === "replay_f0") return decodeReplayCapture(file);
  const model = record(record(record(file?.context)?.settings)?.model);
  const shift = model?.pitch_shift;
  if (
    file?.schema_version !== 1 ||
    !Array.isArray(file.samples) ||
    file.samples.length < 1 ||
    file.samples.length > 600 ||
    typeof shift !== "number" ||
    !Number.isFinite(shift) ||
    Math.abs(shift) > 48
  )
    throw new Error("Expected a version 1 live F0 capture");
  let session: number | undefined;
  let lastBlock = 0;
  let lastChunk = 0;
  const windows = file.samples.map((entry): DebugPitchSnapshot => {
    const sample = record(entry);
    const snapshot = record(sample?.snapshot);
    const pitch = record(snapshot?.pitch);
    const id = sample?.session_id;
    const block = snapshot?.block_id;
    if (
      sample?.type !== "sample" ||
      snapshot?.channel !== "pitch" ||
      !integer(id) ||
      id < 1 ||
      (session !== undefined && session !== id) ||
      !integer(block) ||
      block <= lastBlock ||
      !pitch ||
      pitch.sample_rate !== 16_000 ||
      pitch.hop_samples !== 160 ||
      !integer(pitch.chunk) ||
      pitch.chunk <= lastChunk ||
      !integer(pitch.rmvpe_first_sample) ||
      !integer(pitch.conditioning_first_sample) ||
      !integer(pitch.synth_tail_first_sample) ||
      !Array.isArray(pitch.frames) ||
      pitch.frames.length < 1 ||
      pitch.frames.length > 128
    )
      throw new Error("Invalid F0 snapshot");
    const frames = pitch.frames.map((frame): DebugPitchSnapshot["frames"][number] => {
      if (
        !Array.isArray(frame) ||
        frame.length !== 3 ||
        !hz(frame[0]) ||
        !hz(frame[1], MAX_CONDITION_HZ) ||
        !integer(frame[2]) ||
        frame[2] < 0 ||
        frame[2] > 255
      )
        throw new Error("Invalid F0 frame");
      return [frame[0], frame[1], frame[2]];
    });
    session = id;
    lastBlock = block;
    lastChunk = pitch.chunk;
    return {
      chunk: pitch.chunk,
      sample_rate: pitch.sample_rate,
      hop_samples: pitch.hop_samples,
      rmvpe_first_sample: pitch.rmvpe_first_sample,
      conditioning_first_sample: pitch.conditioning_first_sample,
      synth_tail_first_sample: pitch.synth_tail_first_sample,
      frames,
    };
  });
  return { windows, shift };
}

export function timestamp(track: PitchTrack, frame: number) {
  return track.window_ms / 2 + frame * track.hop_ms;
}

/** Project the captured 16 kHz sample positions onto the WAV analysis frame centers. */
export function captureTracks(capture: PitchCapture, reference: PitchTrack, originMs: number) {
  const n = reference.f0_hz.length;
  const rmvpe = new Float32Array(n).fill(NaN);
  const conditioning = new Float32Array(n).fill(NaN);
  const coarse = new Float32Array(n).fill(NaN);
  const at = (sample: number) =>
    Math.round((sample / 16 - originMs - timestamp(reference, 0)) / reference.hop_ms);
  if (capture.replay) {
    for (const [frame, [raw, shifted, code]] of capture.replay.frames.entries()) {
      const index = at(frame * 160);
      if (index < 0 || index >= n) continue;
      if (raw !== null) rmvpe[index] = raw;
      if (shifted !== null && code !== null) {
        conditioning[index] = shifted;
        coarse[index] = code;
      }
    }
    return { rmvpe, conditioning, coarse };
  }
  const rawPriority = new Uint8Array(n);
  const conditionPriority = new Uint8Array(n);
  for (const window of capture.windows) {
    for (const [frame, [raw, shifted, code]] of window.frames.entries()) {
      const input = window.rmvpe_first_sample + frame * 160;
      const model = window.conditioning_first_sample + frame * 160;
      // The synthesis tail is the part used to form the output block. Prefer it in overlaps.
      const rank = model >= window.synth_tail_first_sample ? 2 : 1;
      const ri = at(input);
      const ci = at(model);
      if (input >= 0 && ri >= 0 && ri < n && rank >= rawPriority[ri]!) {
        rmvpe[ri] = raw;
        rawPriority[ri] = rank;
      }
      if (model >= 0 && ci >= 0 && ci < n && rank >= conditionPriority[ci]!) {
        conditioning[ci] = shifted;
        coarse[ci] = code;
        conditionPriority[ci] = rank;
      }
    }
  }
  return { rmvpe, conditioning, coarse };
}

export function alignedOutput(input: PitchTrack, output: PitchTrack, lagMs: number) {
  return Float32Array.from(input.f0_hz, (_, i) => {
    const j = Math.round((timestamp(input, i) + lagMs - timestamp(output, 0)) / output.hop_ms);
    return output.f0_hz[j] ?? NaN;
  });
}

export function pitchError(reference: Float32Array, output: Float32Array, targetSemitones: number) {
  let compared = 0;
  let agreements = 0;
  let octaves = 0;
  const errors: number[] = [];
  for (let i = 0; i < reference.length; i++) {
    const a = reference[i]!;
    const b = output[i];
    if (!Number.isFinite(a) || b === undefined || !Number.isFinite(b)) continue;
    compared++;
    if (a > 0 === b > 0) agreements++;
    if (a <= 0 || b <= 0) continue;
    const error = Math.abs(1200 * Math.log2(b / a) - 100 * targetSemitones);
    if (Math.abs(error - 1200) <= 100) octaves++;
    errors.push(error);
  }
  errors.sort((a, b) => a - b);
  return {
    compared,
    voiced: errors.length,
    voicingAgreement: compared ? (100 * agreements) / compared : null,
    median: errors.length
      ? (errors[Math.floor((errors.length - 1) / 2)]! + errors[Math.floor(errors.length / 2)]!) / 2
      : null,
    p95: errors[Math.ceil(errors.length * 0.95) - 1] ?? null,
    octaves,
  };
}
