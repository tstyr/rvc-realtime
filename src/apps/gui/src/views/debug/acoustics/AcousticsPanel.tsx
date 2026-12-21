import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../../../store";
import { debugText } from "../strings";
import { AcousticPlot, rangeColors, RangeSpectrumPlot } from "./AcousticPlot";
import type { AcousticProfile } from "./analysis";
import {
  waveRoles,
  type AcousticResult,
  type AnalysisMode,
  type AnalysisRange,
  type AnalysisReply,
  type AnalysisRequest,
  type WaveRole,
} from "./protocol";
import { MAX_WAV_BYTES } from "./wav";

export default function AcousticsPanel({
  mode,
  onBack,
  initialFiles,
}: {
  mode: AnalysisMode;
  onBack: () => void;
  initialFiles?: Partial<Record<WaveRole, File>>;
}) {
  const t = debugText(useStore((state) => state.lang));
  const running = useStore((state) => state.status?.state === "running");
  const [files, setFiles] = useState<Partial<Record<WaveRole, File>>>(initialFiles ?? {});
  const [results, setResults] = useState<AcousticResult[]>([]);
  const [rangeResult, setRangeResult] = useState<{ range: AnalysisRange; outputs: AcousticResult[] } | null>(
    null,
  );
  const [from, setFrom] = useState("0");
  const [until, setUntil] = useState("");
  const [envelope, setEnvelope] = useState(false);
  const [state, setState] = useState<"idle" | "working" | "invalid" | "timeout">("idle");
  const [time, setTime] = useState(0);
  const [logarithmic, setLogarithmic] = useState(false);
  const [levelMatch, setLevelMatch] = useState(false);
  const [profile, setProfile] = useState<AcousticProfile>("speech");
  const [playing, setPlaying] = useState<WaveRole | null>(null);
  const worker = useRef<Worker | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const player = useRef<HTMLAudioElement>(null);
  const audioUrl = useRef<string | null>(null);
  const playingRole = useRef<WaveRole | null>(null);
  const last = Math.max(0, ...results.map((result) => result.duration));
  const commonEnd = results.length ? Math.min(...results.map((result) => result.duration)) : 0;
  const rangeStart = from.trim() === "" ? 0 : Number(from);
  const rangeEnd = until.trim() === "" ? commonEnd : Number(until);
  const validRange = rangeStart >= 0 && rangeEnd <= commonEnd && rangeEnd - rangeStart >= 0.05 - 1e-9;
  const setPlayer = useCallback((element: HTMLAudioElement | null) => {
    if (!element) player.current?.pause();
    player.current = element;
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(timer.current);
      worker.current?.terminate();
      worker.current = null;
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
    };
  }, []);

  const stopWorker = useCallback(() => {
    clearTimeout(timer.current);
    worker.current?.terminate();
    worker.current = null;
  }, []);

  useEffect(() => {
    if (running && worker.current) {
      stopWorker();
      setState("idle");
    }
  }, [running, stopWorker]);

  useEffect(() => {
    const audio = player.current;
    const end = rangeResult?.range.end;
    if (!audio || !playing || end === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const limit = () => {
      const rest = end - audio.currentTime;
      if (rest <= 0.008) {
        audio.pause();
        audio.currentTime = end;
        setTime(end);
      } else {
        timer = setTimeout(limit, Math.max(8, (rest * 1000) / audio.playbackRate));
      }
    };
    limit();
    return () => clearTimeout(timer);
  }, [playing, rangeResult]);

  const analyze = async (range?: AnalysisRange) => {
    stopWorker();
    player.current?.pause();
    if (!range) {
      setResults([]);
      setRangeResult(null);
      setFrom("0");
      setUntil("");
    }
    setPlaying(null);
    setTime(range?.start ?? 0);
    let task: Worker;
    try {
      task = new Worker(new URL("./acoustics.worker.ts", import.meta.url), { type: "module" });
    } catch {
      setState("invalid");
      return;
    }
    worker.current = task;
    setState("working");
    task.onmessage = ({ data }: MessageEvent<AnalysisReply>) => {
      if (worker.current !== task) return;
      stopWorker();
      if (data.type === "analysis") {
        if (range) setRangeResult({ range, outputs: data.outputs });
        else setResults(data.outputs);
        setState("idle");
      } else {
        setState("invalid");
      }
    };
    task.onerror = () => {
      if (worker.current !== task) return;
      stopWorker();
      setState("invalid");
    };
    timer.current = setTimeout(() => {
      if (worker.current !== task) return;
      stopWorker();
      setState("timeout");
    }, 25_000);
    try {
      const inputs: AnalysisRequest["inputs"] = [];
      for (const role of waveRoles) {
        const file = files[role];
        if (!file) continue;
        if (file.size > MAX_WAV_BYTES) throw new Error("WAV data limit");
        inputs.push({ role, bytes: await file.arrayBuffer() });
        if (worker.current !== task) return;
      }
      task.postMessage(
        { mode, inputs, profile, range } satisfies AnalysisRequest,
        inputs.map((input) => input.bytes),
      );
    } catch {
      if (worker.current !== task) return;
      stopWorker();
      setState("invalid");
    }
  };

  const play = (role: WaveRole) => {
    const audio = player.current;
    const file = files[role];
    const result = results.find((item) => item.role === role);
    if (!audio || !file || !result) return;
    if (playing === role && !audio.paused) {
      audio.pause();
      return;
    }
    if (playingRole.current !== role) {
      if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
      audioUrl.current = URL.createObjectURL(file);
      audio.src = audioUrl.current;
      playingRole.current = role;
    }
    const audible = results.filter((item) => item.levels.rms_dbfs > -65);
    const floor = Math.min(result.levels.rms_dbfs, ...audible.map((item) => item.levels.rms_dbfs));
    audio.volume = levelMatch ? 10 ** ((floor - result.levels.rms_dbfs) / 20) : 1;
    const limits = rangeResult?.range;
    audio.currentTime =
      limits && (time < limits.start || time >= limits.end) ? limits.start : Math.min(time, result.duration);
    setPlaying(role);
    void audio.play().catch(() => setPlaying(null));
  };

  return (
    <>
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          onClick={() => void analyze()}
          disabled={running || state === "working" || !waveRoles.some((role) => files[role])}
        >
          {t.analyzeWav}
        </button>
        {state === "working" ? (
          <button
            onClick={() => {
              stopWorker();
              setState("idle");
            }}
          >
            {t.stop}
          </button>
        ) : null}
      </div>
      <p className="muted">{t.wavLimits}</p>
      {running ? <p className="notice">{t.stopForAnalysis}</p> : null}
      {mode === "formants" ? (
        <label>
          {t.analysisVoiceProfile}{" "}
          <select
            value={profile}
            disabled={state === "working"}
            data-testid="acoustic-profile"
            onChange={(event) => {
              setProfile(event.target.value === "singing" ? "singing" : "speech");
              setResults([]);
              setState("idle");
              setTime(0);
            }}
          >
            <option value="speech">{t.analysisSpeech}</option>
            <option value="singing">{t.analysisSinging}</option>
          </select>
        </label>
      ) : null}
      <div className="stack">
        {waveRoles.map((role) => (
          <label className="debug-file" key={role}>
            <span>{t[role]}</span>
            <input
              type="file"
              accept=".wav,audio/wav"
              disabled={state === "working"}
              data-testid={`acoustic-${role}`}
              onChange={(e) => {
                player.current?.pause();
                if (audioUrl.current) URL.revokeObjectURL(audioUrl.current);
                audioUrl.current = null;
                playingRole.current = null;
                setPlaying(null);
                setFiles({ ...files, [role]: e.target.files?.item(0) ?? undefined });
                setResults([]);
                setRangeResult(null);
                setState("idle");
              }}
            />
            {files[role] && files[role] === initialFiles?.[role] && (
              <span className="muted">
                {t.acousticReplaySource} · {files[role]?.name}
              </span>
            )}
          </label>
        ))}
      </div>
      {state === "working" ? <p role="status">{t.analyzing}</p> : null}
      {state === "invalid" || state === "timeout" ? (
        <p role="alert" className="notice error">
          {state === "invalid" ? t.invalidWave : t.analysisTimeout}
        </p>
      ) : null}
      {results.length ? (
        <>
          <div className="row">
            <label>
              {t.cursor} {time.toFixed(2)} s{" "}
              <input
                type="range"
                min={0}
                max={last}
                step={0.01}
                value={time}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTime(next);
                  if (player.current && playing)
                    player.current.currentTime = Math.min(next, player.current.duration || next);
                }}
              />
            </label>
            {mode === "spectrogram" ? (
              <label>
                <input
                  type="checkbox"
                  checked={logarithmic}
                  onChange={(e) => setLogarithmic(e.target.checked)}
                />{" "}
                {t.logFrequency}
              </label>
            ) : null}
            <label>
              <input type="checkbox" checked={levelMatch} onChange={(e) => setLevelMatch(e.target.checked)} />{" "}
              {t.levelMatch}
            </label>
          </div>
          <audio
            ref={setPlayer}
            onTimeUpdate={(e) => {
              const audio = e.currentTarget;
              const end = rangeResult?.range.end;
              if (end !== undefined && audio.currentTime >= end) {
                audio.pause();
                if (audio.currentTime > end) audio.currentTime = end;
                setTime(end);
              } else {
                setTime(audio.currentTime);
              }
            }}
            onEnded={() => setPlaying(null)}
            onPlay={() => setPlaying(playingRole.current)}
            onPause={(e) => {
              if (e.currentTarget.paused) setPlaying(null);
            }}
          />
          <p className="muted">{mode === "spectrogram" ? t.spectrumScale : t.formantLimits}</p>
          {mode === "spectrogram" && (
            <details>
              <summary>{t.spectrumRangeTitle}</summary>
              <p className="muted">{t.spectrumRangeGuide}</p>
              <div className="row">
                <label>
                  {t.spectrumRangeStart}{" "}
                  <input
                    type="number"
                    min={0}
                    max={commonEnd}
                    step="any"
                    value={from}
                    data-testid="spectral-range-start"
                    onChange={(event) => setFrom(event.target.value)}
                  />
                </label>
                <label>
                  {t.spectrumRangeEnd}{" "}
                  <input
                    type="number"
                    min={0}
                    max={commonEnd}
                    step="any"
                    value={until}
                    placeholder={commonEnd.toFixed(3)}
                    data-testid="spectral-range-end"
                    onChange={(event) => setUntil(event.target.value)}
                  />
                </label>
                <button
                  data-testid="spectral-range-run"
                  disabled={!validRange || running || state === "working"}
                  onClick={() => void analyze({ start: rangeStart, end: rangeEnd })}
                >
                  {t.spectrumRangeRun}
                </button>
                {rangeResult && (
                  <button disabled={state === "working"} onClick={() => setRangeResult(null)}>
                    {t.spectrumRangeClear}
                  </button>
                )}
              </div>
              {rangeResult && (
                <section className="stack" data-testid="spectral-range-results">
                  <p>
                    {rangeResult.range.start.toFixed(3)}–{rangeResult.range.end.toFixed(3)} s
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={envelope}
                      onChange={(event) => setEnvelope(event.target.checked)}
                    />{" "}
                    {t.spectralEnvelope}
                  </label>
                  <RangeSpectrumPlot
                    results={rangeResult.outputs}
                    envelope={envelope}
                    logarithmic={logarithmic}
                    label={envelope ? t.spectralEnvelope : t.spectralAverage}
                  />
                  <div className="debug-table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>{t.spectralSignal}</th>
                          <th>RMS (dBFS)</th>
                          <th>{t.clipping}</th>
                          <th>{t.spectralHighBand}</th>
                          <th>{t.spectralQuiet}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rangeResult.outputs.map(({ role, levels, spectrumSummary }) => (
                          <tr key={role}>
                            <th scope="row">
                              <span style={{ color: rangeColors[role] }}>●</span> {t[role]}
                            </th>
                            <td>{levels.rms_dbfs.toFixed(1)}</td>
                            <td>{levels.clipped_frames}</td>
                            <td>
                              {spectrumSummary?.highBandPercent == null
                                ? t.none
                                : `${spectrumSummary.highBandPercent.toFixed(1)}%`}
                            </td>
                            <td>{spectrumSummary?.quietFrameDbfs?.toFixed(1) ?? t.none}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </details>
          )}
          {results.map((result) => {
            const frame = result.pitch
              ? Math.round((1000 * time - result.pitch.window_ms / 2) / result.pitch.hop_ms)
              : -1;
            const hz = (value?: number) => (value && value > 0 ? `${value.toFixed(0)} Hz` : t.none);
            return (
              <section className="stack" key={result.role}>
                <div className="row between">
                  <h3>{t[result.role]}</h3>
                  <button onClick={() => play(result.role)}>
                    {playing === result.role ? t.pauseAudio : t.playAudio}
                  </button>
                </div>
                <div className="row muted">
                  <span>{result.sourceRate} Hz</span>
                  <span>RMS {result.levels.rms_dbfs.toFixed(1)} dBFS</span>
                  <span>
                    {t.clipping} {result.levels.clipped_frames}
                  </span>
                  {result.pitch ? (
                    <>
                      <span>F0 {hz(result.pitch.f0_hz[frame])}</span>
                      {[0, 1, 2].map((i) => {
                        const offset = frame * 3 + i;
                        const prominence = result.pitch?.formants_prominence_db[offset];
                        return (
                          <span key={i}>
                            F{i + 1} {hz(result.pitch?.formants_hz[offset])}
                            {prominence ? ` (${prominence.toFixed(1)} dB)` : ""}
                          </span>
                        );
                      })}
                    </>
                  ) : null}
                </div>
                <AcousticPlot
                  result={result}
                  duration={last}
                  time={time}
                  logarithmic={logarithmic}
                  label={t[result.role]}
                  range={rangeResult?.range}
                />
              </section>
            );
          })}
        </>
      ) : null}
    </>
  );
}
