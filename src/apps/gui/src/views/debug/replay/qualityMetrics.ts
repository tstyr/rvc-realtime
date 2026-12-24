import type { ReplayF0Trace, ReplayQualityTrace } from "../../../api/debug";
import { quantile } from "./adaptiveMetrics.ts";

/** 1 本の折れ線。time は入力の先頭からの秒、value が null の所で線を切る。 */
export type Series = { time: number; value: number | null }[];

type TimeKey = "total_ms" | "index_ms" | "sola_ms" | "loudness_ms" | "resample_ms";
export const TIME_KEYS: TimeKey[] = ["total_ms", "index_ms", "sola_ms", "loudness_ms", "resample_ms"];

/** 合成に渡した F0 から移調分を戻す (推定値と同じ高さで比べるため)。無声と欠測は null。 */
export function f0Series(trace: ReplayF0Trace, stage: "raw" | "conditioning"): Series {
  const index = stage === "raw" ? 0 : 1;
  const factor = stage === "raw" ? 1 : 2 ** (-trace.pitch_shift / 12);
  return trace.frames.map((frame, i) => {
    const hz = frame[index];
    return {
      time: (i * trace.hop_samples) / trace.sample_rate,
      value: hz !== null && hz > 0 ? hz * factor : null,
    };
  });
}

/** 10 ms ごとの index の値。protect は「混合率を下げた割合」(0 = 適用なし) にして返す。 */
export function indexSeries(trace: ReplayQualityTrace, stage: "share" | "confidence" | "protect"): Series {
  return trace.index.map((frame, i) => {
    const time = (i * trace.hop_samples) / 16000;
    if (!frame) return { time, value: null };
    const [, confidence, share, protect] = frame;
    return { time, value: stage === "share" ? share : stage === "confidence" ? confidence : 1 - protect };
  });
}

export function chunkSeries(trace: ReplayQualityTrace, key: "sola_score" | TimeKey): Series {
  return trace.chunks.map((chunk) => ({ time: chunk.sample / 16000, value: chunk[key] }));
}

export interface QualitySummary {
  chunks: number;
  /** 接続する前の音があったチャンクの相関の中央値。 */
  sola_score: number | null;
  /** 続けて 2 回の接続位置の差 (ms) の平均。 */
  sola_move_ms: number | null;
  index_share: number | null;
  index_confidence: number | null;
  protect: number | null;
  times: Record<TimeKey, { mean: number | null; p95: number | null }>;
}

const mean = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

export function qualitySummary(trace: ReplayQualityTrace): QualitySummary {
  const { chunks } = trace;
  const frames = trace.index.filter((frame) => frame !== null);
  const joined = chunks.filter((chunk) => chunk.sola_score !== 0);
  const moves = chunks.slice(1).map((chunk, i) => Math.abs(chunk.sola_offset_ms - chunks[i]!.sola_offset_ms));
  // 最初のチャンクは、構築直後の読み込みを含むので時間の集計から外す
  const timed = chunks.length > 1 ? chunks.slice(1) : chunks;
  const times = Object.fromEntries(
    TIME_KEYS.map((key) => {
      const values = timed.map((chunk) => chunk[key]);
      return [key, { mean: mean(values), p95: quantile(values, 0.95) }];
    }),
  ) as QualitySummary["times"];
  return {
    chunks: chunks.length,
    sola_score: quantile(
      joined.map((chunk) => chunk.sola_score),
      0.5,
    ),
    sola_move_ms: mean(moves),
    index_share: mean(frames.map((frame) => frame[2])),
    index_confidence: mean(frames.map((frame) => frame[1])),
    protect: mean(frames.map((frame) => 1 - frame[3])),
    times,
  };
}

/** 画面の幅に合わせて間引く。1 列ごとの最小と最大を残すので、短い山や谷は消えない。 */
export function columns(series: Series, duration: number, width: number) {
  const result: ([low: number, high: number] | null)[] = Array.from({ length: width }, () => null);
  for (const { time, value } of series) {
    if (value === null || !Number.isFinite(value) || time < 0 || time > duration) continue;
    const column = Math.min(width - 1, Math.floor((time / duration) * width));
    const at = result[column];
    result[column] = at ? [Math.min(at[0], value), Math.max(at[1], value)] : [value, value];
  }
  return result;
}

/** 時刻に最も近い点 (欠測なら null)。 */
export function valueAt(series: Series, time: number): number | null {
  if (!series.length) return null;
  let low = 0;
  let high = series.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (series[middle]!.time < time) low = middle + 1;
    else high = middle;
  }
  const after = series[low]!;
  const before = series[Math.max(0, low - 1)]!;
  return Math.abs(before.time - time) <= Math.abs(after.time - time) ? before.value : after.value;
}
