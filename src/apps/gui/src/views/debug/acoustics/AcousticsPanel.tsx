import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../../../store";
import { debugText } from "../strings";
import { AcousticPlot } from "./AcousticPlot";
import type { AcousticProfile } from "./analysis";
import {
  waveRoles,
  type AcousticResult,
  type AnalysisMode,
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

  const analyze = async () => {
    stopWorker();
    player.current?.pause();
    setResults([]);
    setPlaying(null);
    setTime(0);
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
        setResults(data.outputs);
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
        { mode, inputs, profile } satisfies AnalysisRequest,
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
    audio.currentTime = Math.min(time, result.duration);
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
                setPlaying(null);
                setFiles({ ...files, [role]: e.target.files?.item(0) ?? undefined });
                setResults([]);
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
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onEnded={() => setPlaying(null)}
            onPlay={() => setPlaying(playingRole.current)}
            onPause={(e) => {
              if (e.currentTarget.paused) setPlaying(null);
            }}
          />
          <p className="muted">{mode === "spectrogram" ? t.spectrumScale : t.formantLimits}</p>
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
                />
              </section>
            );
          })}
        </>
      ) : null}
    </>
  );
}
