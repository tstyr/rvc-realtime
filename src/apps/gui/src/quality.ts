import type { ModelSettings } from "./api/types";

/** 自然さの処理。エンジンの既定はすべて無効で、そのときの出力は従来と同じ。 */
export type QualityOptions = Required<
  Pick<ModelSettings, "coherent_chunks" | "steady_sola" | "unvoiced_f0" | "adaptive_index">
>;

export const QUALITY_OFF: QualityOptions = {
  coherent_chunks: false,
  steady_sola: false,
  unvoiced_f0: false,
  adaptive_index: 0,
};

/** 試聴で選ばれた処理だけ (1 人、1 録音)。つなぎ目の 2 つは試聴で選ばれなかった実験機能なので、プリセットでは有効にしない。 */
const NATURAL: QualityOptions = { ...QUALITY_OFF, unvoiced_f0: true, adaptive_index: 1 };

export type PresetId = "original" | "natural" | "high" | "low" | "singing";
export type PresetSettings = QualityOptions & Pick<ModelSettings, "chunk_sec" | "context_sec">;

/**
 * 選択中のモデルの設定のうち、ここにある項目だけを変える (音程、index、話者、全体の設定はそのまま)。
 * チャンク長とコンテキスト長は、試聴で決めた値ではなく、処理時間の計測で選んだ暫定値。
 */
export const PRESETS: Record<PresetId, PresetSettings> = {
  original: { ...QUALITY_OFF, chunk_sec: 0.08, context_sec: 0.4 },
  natural: { ...NATURAL, chunk_sec: 0.08, context_sec: 0.4 },
  high: { ...NATURAL, chunk_sec: 0.16, context_sec: 1 },
  low: { ...NATURAL, chunk_sec: 0.06, context_sec: 0.4 },
  singing: { ...NATURAL, chunk_sec: 0.08, context_sec: 0.8 },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

/** いまの設定に当たるプリセット。どれとも違えば null (個別の設定)。 */
export function currentPreset(settings: ModelSettings): PresetId | null {
  const now: PresetSettings = {
    ...qualityOf(settings),
    chunk_sec: settings.chunk_sec,
    context_sec: settings.context_sec,
  };
  const keys = Object.keys(now) as (keyof PresetSettings)[];
  return (
    PRESET_IDS.find((id) =>
      keys.every((key) => Number(PRESETS[id][key]) === Math.round(Number(now[key]) * 100) / 100),
    ) ?? null
  );
}

/** 項目が無い (古いサーバの) 設定は「無効」とみなす。 */
export function qualityOf(settings: Partial<ModelSettings>): QualityOptions {
  return {
    coherent_chunks: settings.coherent_chunks ?? false,
    steady_sola: settings.steady_sola ?? false,
    unvoiced_f0: settings.unvoiced_f0 ?? false,
    adaptive_index: settings.adaptive_index ?? 0,
  };
}
