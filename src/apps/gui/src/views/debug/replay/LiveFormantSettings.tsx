import { useState } from "react";
import { actions, useStore } from "../../../store";
import { debugText } from "../strings";

export default function LiveFormantSettings({ replayShift }: { replayShift: string | null }) {
  const t = debugText(useStore((store) => store.lang));
  const settings = useStore((store) => store.settings);
  const status = useStore((store) => store.status);
  const canUseF0 = useStore(
    (store) => store.models.find((model) => model.id === store.settings?.model_id)?.has_f0,
  );
  const savedShift = settings?.model?.live_formant_shift ?? 0;
  const savedAdaptive = settings?.model?.live_formant_adaptive === true;
  const [shift, setShift] = useState(String(savedShift));
  const [mode, setMode] = useState(savedShift === 0 ? "standard" : savedAdaptive ? "adaptive" : "manual");
  const backend = settings?.global.backend;
  const supported = backend === "cpu" || backend === "directml";
  const available =
    supported && !!settings?.model && status?.state !== "loading" && status?.state !== "running";
  const value = mode === "standard" ? 0 : Number(shift);
  const adaptive = mode === "adaptive";
  const valid = value >= -3 && value <= 3 && (!adaptive || (value !== 0 && canUseF0 !== false));
  const changed = value !== savedShift || adaptive !== savedAdaptive;
  const effective = status?.engine?.live_formant_shift;
  return (
    <details className="stack">
      <summary>{t.liveFormantTitle}</summary>
      <p>{supported ? t.liveFormantLimit : t.replayUnsupported}</p>
      <div className="row">
        <label>
          {t.liveFormantMode}{" "}
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value)}
            disabled={!available}
            data-testid="live-formant-mode"
          >
            <option value="standard">{t.liveFormantStandard}</option>
            <option value="manual">{t.liveFormantManual}</option>
            <option value="adaptive" disabled={canUseF0 === false}>
              {t.adaptiveTitle}
            </option>
          </select>
        </label>
        {mode !== "standard" && (
          <label>
            {t.replayFormant}{" "}
            <input
              type="number"
              min={-3}
              max={3}
              step={0.25}
              value={shift}
              disabled={!available}
              onChange={(event) => setShift(event.target.value)}
              data-testid="live-formant-shift"
            />
          </label>
        )}
        {replayShift && Number(replayShift) !== 0 && mode !== "standard" && (
          <button disabled={!available} onClick={() => setShift(replayShift)}>
            {t.liveFormantCopy}
          </button>
        )}
        <button
          disabled={!available || !valid || !changed}
          data-testid="live-formant-save"
          onClick={() => void actions.patch({ live_formant_shift: value, live_formant_adaptive: adaptive })}
        >
          {t.liveFormantSave}
        </button>
      </div>
      {!available && supported && settings?.model && <p className="muted">{t.replayStopLive}</p>}
      {effective != null && (
        <p>
          {t.liveFormantCurrent} {effective.toFixed(2)} ·{" "}
          {(1000 * (status?.engine?.formant_delay_sec ?? 0)).toFixed(1)} ms
          {status?.engine?.live_formant_limited ? ` · ${t.liveFormantLoad}` : ""}
        </p>
      )}
    </details>
  );
}
