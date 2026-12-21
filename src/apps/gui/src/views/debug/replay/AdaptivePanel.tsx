import { useEffect, useRef, useState } from "react";
import type { ReplayOptions } from "../../../api/debug";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import { ADAPTIVE_VERSION, assess, type TrialWindow } from "./adaptiveMetrics";
import { profileKey, runAdaptive, type MeasuredTake } from "./adaptiveRun";
import { ReplayAudio } from "./ReplayPanel";
import CandidateCharts from "./CandidateCharts";

const PROFILE_KEY = "rvc-adaptive-formant-profile-v1";
type Profile = { label: string; key: string; shift: number };

function loadProfile(): Profile | null {
  try {
    const stored = localStorage.getItem(PROFILE_KEY);
    if (!stored || stored.length > 12_000) return null;
    const profile = JSON.parse(stored) as Profile;
    return typeof profile.label === "string" &&
      typeof profile.key === "string" &&
      Number.isFinite(profile.shift) &&
      Math.abs(profile.shift) <= 3
      ? profile
      : null;
  } catch {
    return null;
  }
}

function display(value: number | null, digits = 1) {
  return value === null ? "—" : value.toFixed(digits);
}

function Metrics({ values }: { values: TrialWindow }) {
  return (
    <>
      <td>
        {display(values.distance, 3)} / {display(values.distance90, 3)} ({values.hits})
      </td>
      <td>{display(values.weight, 3)}</td>
      <td>
        {display(values.p95)} / {display(values.voicing)}% ({values.voiced})
      </td>
      <td>
        {display(values.rms)} / {display(values.clip * 100, 2)}%
      </td>
    </>
  );
}

export default function AdaptivePanel({
  file,
  options,
  onBack,
  onApply,
}: {
  file: File;
  options: ReplayOptions;
  onBack: () => void;
  onApply: (shift: number) => void;
}) {
  const t = debugText(useStore((store) => store.lang));
  const connected = useStore((store) => store.connected);
  const [takes, setTakes] = useState<MeasuredTake[]>([]);
  const [running, setRunning] = useState(false);
  const [activity, setActivity] = useState("");
  const [error, setError] = useState("");
  const [recommendation, setRecommendation] = useState<number | null | undefined>();
  const [selected, setSelected] = useState(0);
  const [profile, setProfile] = useState(loadProfile);
  const [label, setLabel] = useState("");
  const [ratings, setRatings] = useState<Record<number, { naturalness?: number; clarity?: number }>>({});
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const baseline = takes[0];
  const candidate = takes.find((take) => take.metrics.shift === selected);
  const useProfile = !!baseline && profile?.key === profileKey(baseline.manifest);
  const finished = recommendation !== undefined;
  const start = async () => {
    if (!connected || request.current) return;
    const current = new AbortController();
    request.current = current;
    setError("");
    setActivity("");
    setTakes([]);
    setRatings({});
    setRecommendation(undefined);
    setSelected(0);
    setRunning(true);
    try {
      const result = await runAdaptive(
        file,
        options,
        current.signal,
        (index, shift, percent) =>
          setActivity(`${index} / ≤9 · ${shift > 0 ? "+" : ""}${shift} · ${percent}%`),
        (take) => setTakes((previous) => [...previous, take]),
      );
      if (!current.signal.aborted) {
        setRecommendation(result);
        setSelected(result ?? 0);
      }
    } catch (failure) {
      setError(current.signal.aborted ? "cancelled" : failure instanceof Error ? failure.message : "measure");
    } finally {
      if (request.current === current) {
        request.current = null;
        setRunning(false);
      }
    }
  };
  const saveProfile = () => {
    if (!baseline || selected === 0 || !label.trim()) return;
    const next = { label: label.trim(), shift: selected, key: profileKey(baseline.manifest) };
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
      setProfile(next);
    } catch {
      setError("storage");
    }
  };
  const forget = () => {
    try {
      localStorage.removeItem(PROFILE_KEY);
      setProfile(null);
    } catch {
      setError("storage");
    }
  };
  const report = () => {
    const data = {
      version: ADAPTIVE_VERSION,
      recommendation,
      takes: takes.map(({ manifest, metrics }) => ({ manifest, metrics })),
      listening_ratings: ratings,
    };
    saveBlob(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      "rvc-adaptive-formant.json",
    );
  };
  const comparison =
    candidate && baseline ? (candidate !== baseline ? [baseline, candidate] : [baseline]) : [];
  const rms = (take: MeasuredTake) => take.metrics.calibration.rms;
  const matchLevel = comparison.length ? Math.min(...comparison.map(rms)) : 0;
  const messages: Record<string, string> = {
    wave: t.invalidWave,
    input: t.adaptiveInput,
    cancelled: t.adaptiveCancelled,
    changed: t.adaptiveChanged,
    timeout: t.adaptiveTimeout,
    conflict: t.replayConflict,
    storage: t.replayStorageError,
  };
  const decisions = {
    baseline: t.adaptiveBaseline,
    insufficient: t.adaptiveInsufficient,
    noIndex: t.adaptiveNoIndex,
    quality: t.adaptiveQuality,
    time: t.adaptiveTime,
    holdout: t.adaptiveHoldout,
    eligible: t.adaptiveEligible,
  };
  return (
    <section className="stack">
      <h3>{t.adaptiveTitle}</h3>
      <p>{t.adaptiveGuide}</p>
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button disabled={running || !connected} onClick={() => void start()} data-testid="adaptive-start">
          {t.replayRun}
        </button>
        {running && <button onClick={() => request.current?.abort()}>{t.replayCancel}</button>}
        {takes.length > 0 && <button onClick={report}>{t.saveJson}</button>}
      </div>
      {running && <p role="status">{activity || t.replayBuilding}</p>}
      {error && <p role="alert">{messages[error] ?? t.replayFailed}</p>}
      {finished && (
        <p role="status" data-testid="adaptive-result">
          {recommendation === null
            ? t.adaptiveInsufficient
            : recommendation === 0
              ? t.adaptiveKeep
              : `${t.adaptiveRecommend} ${recommendation}`}
        </p>
      )}
      {baseline && (
        <>
          <p className="muted">{t.adaptiveLimits}</p>
          {finished && (
            <details>
              <summary>{t.adaptiveCharts}</summary>
              <p>
                <span style={{ color: "#377dc0" }}>●</span> {t.adaptiveCalibration} ·{" "}
                <span style={{ color: "#cb732f" }}>●</span> {t.adaptiveValidation}
              </p>
              <CandidateCharts
                trials={takes.map(({ metrics }) => metrics)}
                labels={[t.adaptiveChartDistance, t.adaptiveChartPitch, "RTF"]}
              />
            </details>
          )}
          <div className="debug-table-scroll">
            <table>
              <thead>
                <tr>
                  <th rowSpan={2}>{t.replayFormant}</th>
                  <th colSpan={4}>{t.adaptiveCalibration}</th>
                  <th colSpan={4}>{t.adaptiveValidation}</th>
                  <th rowSpan={2}>RTF</th>
                  <th rowSpan={2}>{t.adaptiveDecision}</th>
                </tr>
                <tr>
                  {[0, 1].map((i) => (
                    <MetricHeaders key={i} labels={t} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...takes]
                  .sort((a, b) => a.metrics.shift - b.metrics.shift)
                  .map(({ metrics }) => (
                    <tr key={metrics.shift}>
                      <td>
                        <button
                          aria-pressed={metrics.shift === selected}
                          onClick={() => setSelected(metrics.shift)}
                        >
                          {metrics.shift}
                        </button>
                      </td>
                      <Metrics values={metrics.calibration} />
                      <Metrics values={metrics.holdout} />
                      <td>{display(metrics.rtf, 3)}</td>
                      <td>{decisions[assess(metrics, baseline.metrics)]}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {comparison.length > 0 && (
            <ReplayAudio
              file={file}
              takes={comparison.map(({ wav, manifest, metrics }) => ({
                id: metrics.shift,
                wav,
                manifest,
                volume: 10 ** ((matchLevel - rms({ wav, manifest, metrics })) / 20),
              }))}
            />
          )}
          <div className="row">
            <button disabled={!finished || !candidate} onClick={() => onApply(selected)}>
              {t.adaptiveApply} {selected}
            </button>
            <button onClick={() => onApply(0)}>{t.adaptiveReset}</button>
          </div>
          {finished && candidate && selected !== 0 && (
            <div className="row">
              <label>
                {t.adaptiveProfileId}{" "}
                <input value={label} maxLength={48} onChange={(event) => setLabel(event.target.value)} />
              </label>
              <button onClick={saveProfile} disabled={!label.trim()}>
                {t.adaptiveStore}
              </button>
            </div>
          )}
          {finished && candidate && (
            <div className="row">
              {(["naturalness", "clarity"] as const).map((key) => (
                <label key={key}>
                  {key === "naturalness" ? t.adaptiveNaturalness : t.adaptiveClarity} ({selected}){" "}
                  <select
                    value={ratings[selected]?.[key] ?? ""}
                    onChange={(event) => {
                      const value = parseInt(event.target.value, 10) || undefined;
                      setRatings((previous) => ({
                        ...previous,
                        [selected]: { ...previous[selected], [key]: value },
                      }));
                    }}
                  >
                    <option value="">{t.none}</option>
                    {[1, 2, 3, 4, 5].map((score) => (
                      <option key={score} value={score}>
                        {score}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
        </>
      )}
      {profile && (
        <div className="row">
          <span>
            {profile.label} · {profile.shift}
          </span>
          <button disabled={!useProfile || running} onClick={() => onApply(profile.shift)}>
            {t.adaptiveUseProfile}
          </button>
          <button onClick={forget}>{t.adaptiveDeleteProfile}</button>
          {baseline && !useProfile && <span>{t.adaptiveChanged}</span>}
        </div>
      )}
    </section>
  );
}

function MetricHeaders({ labels: t }: { labels: ReturnType<typeof debugText> }) {
  return (
    <>
      <th>{t.adaptiveDistance}</th>
      <th>{t.adaptiveWeight}</th>
      <th>{t.adaptivePitch}</th>
      <th>{t.adaptiveLevel}</th>
    </>
  );
}
