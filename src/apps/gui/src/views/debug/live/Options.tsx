import type { ModuleId } from "./protocol";
import type { Preferences } from "./settings";
import { translate, moduleName } from "./labels";

export function Options({
  id,
  value,
  change,
  lang,
  actions,
}: {
  id: ModuleId;
  value: Preferences;
  change: (patch: Partial<Preferences>) => void;
  lang: string;
  actions?: React.ReactNode;
}) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const on = (label: string, key: "pinned" | "compact" | "normalize" | "logarithmic" | "autoScroll") => (
    <label>
      <input
        type="checkbox"
        checked={value[key]}
        onChange={(event) => change({ [key]: event.target.checked })}
      />{" "}
      {label}
    </label>
  );
  const slider = (label: string, key: keyof Preferences, min: number, max: number, step: number) => (
    <label>
      {label} <output>{value[key]}</output>
      <input
        type="range"
        value={Number(value[key])}
        {...{ min, max, step }}
        onChange={(event) => change({ [key]: event.target.valueAsNumber })}
      />
    </label>
  );
  const select = (label: string, key: keyof Preferences, options: [string, string][]) => (
    <label>
      {label}{" "}
      <select value={String(value[key])} onChange={(event) => change({ [key]: event.target.value })}>
        {options.map(([stored, text]) => (
          <option key={stored} value={stored}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <details className="live-options">
      <summary aria-label={`${moduleName(lang, id)} · ${t("表示設定", "Display settings")}`}>
        {t("表示設定", "Display settings")}
      </summary>
      <div className="live-controls">
        {on(t("最前面", "Always on top"), "pinned")}
        {on(t("コンパクト", "Compact"), "compact")}
        {slider(t("パネル不透明度", "Panel opacity"), "opacity", 0.35, 1, 0.05)}
        {slider(t("表示倍率", "Zoom"), "zoom", 0.75, 2, 0.05)}
        {slider(t("表示更新 Hz", "Display refresh Hz"), "hz", 1, 15, 1)}
        {(id === "pitch" || id === "f0") && slider("A4 (Hz)", "a4", 400, 480, 0.5)}
        {id === "pitch" &&
          select(t("検出元", "Source"), "source", [
            ["raw", "RMVPE"],
            ["conditioning", t("合成条件", "Synthesis conditioning")],
          ])}
        {id === "f0" &&
          select(t("縦軸", "Pitch axis"), "units", [
            ["hz", "Hz"],
            ["note", t("音名", "Notes")],
            ["cents", t("A4 からの cents", "Cents from A4")],
          ])}
        {(id === "f0" || id === "waveform" || id === "spectrogram" || id === "buffers") &&
          slider(t("表示範囲 (秒)", "Time range (s)"), "range", 1, 30, 1)}
        {(id === "waveform" || id === "spectrogram") &&
          select(t("入出力", "Channels"), "lanes", [
            ["both", t("上下比較", "Compare")],
            ["input", t("入力", "Input")],
            ["output", t("出力", "Output")],
            ...(id === "waveform" ? [["overlay", t("重ね合わせ", "Overlay")] as [string, string]] : []),
          ])}
        {id === "waveform" && on(t("表示を正規化", "Normalize display"), "normalize")}
        {id === "waveform" && slider(t("振幅倍率", "Amplitude scale"), "amplitude", 0.25, 4, 0.25)}
        {id === "spectrogram" && on(t("対数周波数軸", "Log frequency axis"), "logarithmic")}
        {id === "spectrogram" &&
          slider(t("上限周波数 (Hz)", "Upper frequency (Hz)"), "maxHz", 1000, 48000, 1000)}
        {id === "spectrogram" && slider(t("色の下限 (dBFS)", "Color floor (dBFS)"), "floor", -120, -20, 5)}
        {id === "buffers" && slider(t("占有率の警告 (%)", "Occupancy warning (%)"), "threshold", 5, 100, 1)}
        {id === "index" && slider(t("水平回転", "Yaw"), "yaw", -3.15, 3.15, 0.05)}
        {id === "index" && slider(t("上下回転", "Tilt"), "tilt", -1.5, 1.5, 0.05)}
        {id === "index" && slider(t("投影倍率", "Projection zoom"), "indexZoom", 0.5, 4, 0.1)}
        {id === "logs" && on(t("自動スクロール", "Auto-scroll"), "autoScroll")}
        {id === "logs" &&
          select(t("レベル", "Level"), "level", [
            ["", t("すべて", "All")],
            ["info", "INFO"],
            ["warn", "WARN"],
            ["error", "ERROR"],
          ])}
        {actions}
      </div>
    </details>
  );
}
