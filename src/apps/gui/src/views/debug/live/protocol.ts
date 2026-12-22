import type { DebugContext, DebugPitchSnapshot, DebugSample } from "../../../api/debug";
import type { Vec3 } from "../index/IndexPlot";

export const modules = [
  "pitch",
  "f0",
  "index",
  "performance",
  "logs",
  "spectrogram",
  "buffers",
  "waveform",
] as const;
export type ModuleId = (typeof modules)[number];
export function isModule(value: unknown): value is ModuleId {
  return modules.includes(value as ModuleId);
}

export const version = 1;
export const feedsFor = (opened: ModuleId[]) => [
  ...new Set(opened.map((id) => (id === "f0" ? "pitch" : id))),
];
export type LinkState = "off" | "connecting" | "active" | "waiting";
export type PitchSource = "raw" | "conditioning";
export type Peak = [number, number];
export type WaveLane = { rate: number; frames: number; clips: number; peaks: Peak[] };
export type WavePair = { input: WaveLane; output: WaveLane };
export type SpectrumLane = { rate: number; fft: number; db: Float32Array };
export type SpectrumPair = { input: SpectrumLane | null; output: SpectrumLane | null };
export interface IndexView {
  revision: number;
  vectors: number;
  explained: Vec3;
  points: [number, string, number, number, Vec3, Vec3][];
}
export interface IndexReading {
  sample: number;
  input: Vec3;
  mixed: Vec3;
  protected: Vec3;
  search_ms: number;
  hits: [string, number, number, Vec3 | null][];
}
export interface LogLine {
  seq: number;
  level: "info" | "warn" | "error";
  text: string;
}
export type Snapshot<C> = Extract<DebugSample["snapshot"], { channel: C }>;
export type Datum =
  Snapshot<"pitch" | "performance" | "buffers"> | WavePair | SpectrumPair | IndexReading | LogLine;
export type Item<D = Datum> = { seq: number; ms: number; block: number; value: D };
export type Stream = { epoch: number; block: number; elapsed_ms: number };
export type ServerMessage = { version: number } & (
  | { type: "hello" | "index_preparing" }
  | { type: "index_error"; code: string }
  | (Stream &
      (
        | { type: "context"; context: DebugContext | null }
        | { type: "logs"; logs: LogLine[] }
        | { type: "index_view"; index: IndexView | null }
        | {
            type: "sample";
            pitch?: Snapshot<"pitch"> | null;
            performance?: Snapshot<"performance"> | null;
            buffers?: Snapshot<"buffers"> | null;
            index?: IndexReading | null;
            wave?: WavePair | null;
          }
      ))
);

export function parsePcm(bytes: ArrayBuffer) {
  if (bytes.byteLength < 44 || bytes.byteLength > 44 + 4 * 4800) return null;
  const view = new DataView(bytes);
  if (view.getUint32(0) !== 0x52565331) return null;
  const inputRate = view.getUint32(28, true);
  const inputCount = view.getUint32(32, true);
  const outputRate = view.getUint32(36, true);
  const outputCount = view.getUint32(40, true);
  const valid = (rate: number, count: number) => !count || (rate >= 8000 && rate <= 192000 && count <= 4800);
  if (
    !valid(inputRate, inputCount) ||
    !valid(outputRate, outputCount) ||
    44 + 2 * (inputCount + outputCount) !== bytes.byteLength
  )
    return null;
  const lane = (offset: number, rate: number, count: number) =>
    count
      ? {
          rate,
          samples: Float32Array.from(
            { length: count },
            (_, i) => view.getInt16(offset + 2 * i, true) / 32767,
          ),
        }
      : null;
  return {
    epoch: Number(view.getBigUint64(4, true)),
    block: Number(view.getBigUint64(12, true)),
    elapsed_ms: Number(view.getBigUint64(20, true)),
    input: lane(44, inputRate, inputCount),
    output: lane(44 + 2 * inputCount, outputRate, outputCount),
  };
}

export function pitchValue(hz: unknown) {
  return typeof hz === "number" && Number.isFinite(hz) && hz >= 0 ? hz : null;
}
export function noteFor(hz: number | null, a4: number) {
  if (!hz || pitchValue(hz) === null || !Number.isFinite(a4) || a4 <= 0) return null;
  const midi = 69 + 12 * Math.log2(hz / a4);
  const nearest = Math.round(midi);
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  return {
    name: `${names[((nearest % 12) + 12) % 12]}${Math.floor(nearest / 12) - 1}`,
    cents: (midi - nearest) * 100,
    midi,
  };
}
export function alignedPitch(pitches: DebugPitchSnapshot[], source: PitchSource, start: number) {
  const samples = new Map<number, number | null>();
  for (const pitch of pitches) {
    if (!(pitch.hop_samples > 0 && pitch.sample_rate > 0)) continue;
    const first = source === "raw" ? pitch.rmvpe_first_sample : pitch.conditioning_first_sample;
    const column = source === "raw" ? 0 : 1;
    for (const [index, frame] of pitch.frames.entries()) {
      const sample = first + index * pitch.hop_samples;
      if (sample >= 0 && sample / pitch.sample_rate >= start)
        samples.set(sample / pitch.sample_rate, pitchValue(frame[column]));
    }
  }
  return [...samples.entries()].sort(([a], [b]) => a - b);
}

export function appendBounded<T>(items: T[], next: T[], limit: number) {
  return [...items, ...next].slice(-limit);
}
