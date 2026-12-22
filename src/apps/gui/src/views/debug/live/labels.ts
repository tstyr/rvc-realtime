import type { ModuleId } from "./protocol";

export const translate = (lang: string, ja: string, en: string) => (lang === "ja" ? ja : en);
const names: Record<ModuleId, [string, string]> = {
  pitch: ["検出ピッチ", "Detected Pitch"],
  f0: ["F0 タイムライン", "F0 Timeline"],
  index: ["ライブ INDEX", "Live INDEX Explorer"],
  performance: ["処理負荷", "Performance Monitor"],
  logs: ["推論ログ", "Inference Logs"],
  spectrogram: ["スペクトログラム", "Realtime Spectrogram"],
  buffers: ["音声バッファ", "Audio Buffer Monitor"],
  waveform: ["入出力波形", "Input / Output Waveform"],
};
const descriptions: Record<ModuleId, [string, string]> = {
  pitch: ["音名・周波数・基準音との差", "Note, frequency and tuning"],
  f0: ["RMVPE と合成条件の推移", "Aligned RMVPE and synthesis F0"],
  index: ["実検索ヒットと PCA 投影", "Actual search hits and PCA projection"],
  performance: ["処理時間・分位点・使用 GPU", "Processing time, percentiles and GPU"],
  logs: ["時刻・発生元・レベル", "Timestamps, sources and severity"],
  spectrogram: ["変換前後の周波数成分", "Frequency content before and after conversion"],
  buffers: ["キュー占有量とドロップ", "Queue occupancy and drops"],
  waveform: ["入力・出力の振幅とクリップ", "Input/output amplitude and clipping"],
};
export const moduleName = (lang: string, id: ModuleId) => translate(lang, ...names[id]);
export const moduleDescription = (lang: string, id: ModuleId) => translate(lang, ...descriptions[id]);
