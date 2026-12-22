import { useState, useSyncExternalStore } from "react";
import { useStore } from "../../../store";
import { moduleDescription, moduleName, translate } from "./labels";
import { Options } from "./Options";
import { modules } from "./protocol";
import { workspace } from "./workspace";
import "./workspace.css";

export default function Launcher() {
  const lang = useStore((state) => state.lang);
  const status = useStore((state) => state.status);
  const model = useStore((state) => state.models.find((m) => m.id === state.settings?.model_id));
  const { layout, opened, state, enabled, error } = useSyncExternalStore(workspace.subscribe, workspace.get);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState("");
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const engine = status?.engine;
  const backend = engine?.backend;
  const supported = !backend || backend === "cpu" || backend === "directml";
  const last = layout.enabled;
  const pin = opened.length > 0 && opened.every((id) => layout.options[id].pinned);
  const stateText = {
    off: enabled
      ? t("表示するモジュールを開いてください。", "Open a module to begin capture.")
      : t("診断採取は停止中です。", "Diagnostic capture is off."),
    connecting: t("診断に接続中です。", "Connecting to diagnostics."),
    active:
      status?.state === "running"
        ? t("診断を採取しています。", "Collecting diagnostics.")
        : t("変換開始を待っています。", "Connected. Waiting for conversion."),
    waiting: t(
      "再接続を待っています。従来の診断セッションを使用中の場合は停止してください。",
      "Waiting to reconnect. Stop any active legacy debug session.",
    ),
  }[state];
  return (
    <div className="live-launcher stack" data-testid="live-launcher">
      <div className="row">
        <button
          data-testid="live-toggle-capture"
          aria-pressed={enabled}
          onClick={() => workspace.enable(!enabled)}
        >
          {enabled ? t("診断採取を停止", "Stop capture") : t("診断採取を開始", "Start capture")}
        </button>
        <span role="status">{stateText}</span>
      </div>
      <div className="row">
        <button onClick={() => void workspace.show([...modules], lang)} data-testid="live-show-all">
          {t("すべて表示", "Show all")}
        </button>
        <button disabled={!opened.length} onClick={() => void workspace.closeAll()}>
          {t("すべて閉じる", "Close all")}
        </button>
        <button
          disabled={!last.length || opened.join() === last.join()}
          onClick={() => void workspace.show(last, lang)}
        >
          {t("前回の配置を復元", "Restore last layout")}
        </button>
        <button onClick={() => void workspace.place(true)}>{t("配置リセット", "Reset placement")}</button>
        <button onClick={() => void workspace.place(false, !pin)}>
          {pin ? t("最前面を一括解除", "Unpin all") : t("すべて最前面", "Pin all")}
        </button>
      </div>
      <div className="row">
        <label>
          {t("プリセット", "Preset")}{" "}
          <select value={preset} onChange={(event) => setPreset(event.target.value)}>
            <option value="">{t("選択", "Select")}</option>
            {layout.presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <button disabled={!preset} onClick={() => void workspace.loadPreset(preset, lang)}>
          {t("読込", "Load")}
        </button>
        <button
          disabled={!preset}
          onClick={() => {
            workspace.deletePreset(preset);
            setPreset("");
          }}
        >
          {t("削除", "Delete")}
        </button>
        <input
          type="text"
          value={name}
          maxLength={48}
          onChange={(e) => setName(e.target.value)}
          aria-label={t("保存するプリセット名", "Preset name")}
          placeholder={t("プリセット名", "Preset name")}
        />
        <button
          disabled={!name.trim()}
          onClick={() => {
            workspace.savePreset(name);
            setPreset(name.trim());
            setName("");
          }}
        >
          {t("現在の配置を保存", "Save layout")}
        </button>
      </div>
      {error && (
        <p className="notice" role="alert">
          {error === "window"
            ? t("ウィンドウの操作に失敗しました。", "Window operation failed.")
            : t("ローカル設定を保存できませんでした。", "Could not save local settings.")}
        </p>
      )}
      <div className="live-cards">
        {modules.map((id) => {
          const visible = opened.includes(id);
          const availability =
            (id === "pitch" || id === "f0") && (!supported || (engine && !engine.has_f0))
              ? t("現在の変換では取得不可", "Unavailable for this conversion")
              : id === "index" && !supported
                ? t("現在のバックエンドでは取得不可", "Unavailable on this backend")
                : id === "index" && model && !model.has_index
                  ? t("選択モデルに INDEX がありません", "Selected model has no INDEX")
                  : id === "index"
                    ? t("変換停止中に PCA を準備", "Prepare PCA with conversion stopped")
                    : t("利用可能", "Available");
          return (
            <article key={id} className="live-card" data-testid={`live-card-${id}`}>
              <h3>{moduleName(lang, id)}</h3>
              <p>{moduleDescription(lang, id)}</p>
              <small>{availability}</small>
              <div className="row">
                <button aria-pressed={visible} onClick={() => void workspace.toggle(id, lang)}>
                  {visible ? t("閉じる", "Close") : t("ウィンドウを開く", "Open window")}
                </button>
                {visible && (
                  <button onClick={() => void workspace.focus(id, lang)}>
                    {t("前面に表示", "Bring forward")}
                  </button>
                )}
              </div>
              <Options
                id={id}
                value={layout.options[id]}
                lang={lang}
                change={(patch) => void workspace.options(id, patch)}
              />
            </article>
          );
        })}
      </div>
    </div>
  );
}
