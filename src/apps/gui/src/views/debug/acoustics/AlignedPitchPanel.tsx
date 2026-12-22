import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../../../store";
import { pitchNote } from "../pitchNote";
import { debugText } from "../strings";
import { AlignedPitchPlot, type PitchLine, type PitchScale } from "./AlignedPitchPlot";
import { alignedOutput, captureTracks, pitchError, timestamp } from "./alignment";
import type { PitchPair, PitchPairReply, PitchPairRequest } from "./pitchPair";
import { estimateVibrato, vibratoSpan } from "./vibrato";
import LiveWaveRecorder, { type LiveWavePair } from "./LiveWaveRecorder";

type Role = "input" | "output";
type JobState = "idle" | "working" | "wave" | "trace" | "timeout";

function numberIn(value: string, min: number, max: number) {
  const n = Number(value);
  return value.trim() && Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function Comparison({ result, input, output }: { result: PitchPair; input: File; output: File }) {
  const t = debugText(useStore((s) => s.lang));
  const [time, setTime] = useState(0);
  const [scale, setScale] = useState<PitchScale>("hz");
  const [manual, setManual] = useState("");
  const [origin, setOrigin] = useState(result.capture?.replay ? "0" : "");
  const [target, setTarget] = useState(String(result.capture?.shift ?? 0));
  const [playing, setPlaying] = useState<Role | null>(null);
  const [showVibrato, setShowVibrato] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const source = useRef<{ url: string; role: Role } | null>(null);
  const duration = result.inputSeconds * 1000;
  const replay = result.capture?.replay;
  const nominalLag = replay ? (1000 * replay.latency_samples) / replay.wave_sample_rate : null;
  const lag =
    manual === ""
      ? result.alignment?.reliable
        ? result.alignment.lagMs
        : nominalLag
      : numberIn(manual, -30_000, 30_000);
  const anchor = numberIn(origin, -3_600_000, 86_400_000);
  const shift = numberIn(target, -48, 48);
  const streams = useMemo(() => {
    const trace =
      result.capture && anchor !== null ? captureTracks(result.capture, result.input, anchor) : null;
    const after = lag !== null ? alignedOutput(result.input, result.output, lag) : null;
    return { trace, after };
  }, [result, anchor, lag]);
  const lines = useMemo(() => {
    const rows: PitchLine[] = [
      { label: t.inputWaveF0, values: result.input.f0_hz, color: "--app-foreground", dash: [] },
    ];
    if (streams.trace) {
      rows.push(
        { label: t.rmvpeRaw, values: streams.trace.rmvpe, color: "--app-warn", dash: [2, 2] },
        { label: t.synthesisPitch, values: streams.trace.conditioning, color: "--app-ok", dash: [7, 3] },
      );
    }
    if (streams.after)
      rows.push({ label: t.outputWaveF0, values: streams.after, color: "--app-danger", dash: [2, 3, 6, 3] });
    return rows;
  }, [t, result, streams]);
  const summary = useMemo(
    () => (streams.after && shift !== null ? pitchError(result.input.f0_hz, streams.after, shift) : null),
    [result, streams.after, shift],
  );
  const conditionSummary = useMemo(
    () => (streams.after && streams.trace ? pitchError(streams.trace.conditioning, streams.after, 0) : null),
    [streams],
  );
  const overlap =
    streams.trace?.rmvpe.some(Number.isFinite) || streams.trace?.conditioning.some(Number.isFinite);
  const start = timestamp(result.input, 0);
  const frame = Math.round((time - start) / result.input.hop_ms);
  const canPlayOutput = lag !== null && time + lag >= 0 && time + lag < result.outputSeconds * 1000;
  const vibrato = useMemo(() => {
    if (!showVibrato || !streams.after) return null;
    const span = vibratoSpan(result.input.f0_hz, streams.after, frame, result.input.hop_ms);
    if (!span) return null;
    const [first, end] = span;
    return {
      from: timestamp(result.input, first) / 1000,
      until: timestamp(result.input, end - 1) / 1000,
      rows: lines.map(({ label, values }) => ({
        label,
        measurement: estimateVibrato(values.subarray(first, end), result.input.hop_ms),
      })),
    };
  }, [showVibrato, streams.after, result.input, frame, lines]);

  const setPlayer = useCallback((element: HTMLAudioElement | null) => {
    if (!element) audio.current?.pause();
    audio.current = element;
  }, []);
  useEffect(
    () => () => {
      if (source.current) URL.revokeObjectURL(source.current.url);
    },
    [],
  );

  const play = (role: Role) => {
    const player = audio.current;
    if (!player) return;
    if (playing === role && !player.paused) {
      player.pause();
      return;
    }
    if (source.current?.role !== role) {
      player.pause();
      if (source.current) URL.revokeObjectURL(source.current.url);
      source.current = { url: URL.createObjectURL(role === "input" ? input : output), role };
      player.src = source.current.url;
    }
    player.currentTime = (time + (role === "output" ? (lag ?? 0) : 0)) / 1000;
    void player.play().then(
      () => setPlaying(role),
      () => setPlaying(null),
    );
  };
  const seek = (next: number) => {
    setTime(next);
    const player = audio.current;
    if (!player || player.paused) return;
    const position = (next + (playing === "output" ? (lag ?? 0) : 0)) / 1000;
    if (position >= 0 && position < player.duration) player.currentTime = position;
    else player.pause();
  };
  const pitchValue = (hz: number | undefined) =>
    hz === undefined || !Number.isFinite(hz)
      ? t.none
      : hz === 0
        ? t.unvoiced
        : `${hz.toFixed(1)} Hz${scale === "note" ? ` · ${pitchNote(hz)}` : ""}`;
  const cents = (n: number | null | undefined) => (n == null ? t.none : `${n.toFixed(1)} cents`);

  return (
    <section className="stack">
      <div className="row">
        <label>
          {t.outputLag}{" "}
          <input
            data-testid="aligned-lag"
            type="number"
            min={-30_000}
            max={30_000}
            step="any"
            value={manual}
            placeholder={lag === null ? t.none : String(Number(lag.toFixed(2)))}
            onChange={(e) => {
              audio.current?.pause();
              setManual(e.target.value);
            }}
          />
        </label>
        <label>
          {t.targetShift}{" "}
          <input
            data-testid="aligned-target"
            type="number"
            min={-48}
            max={48}
            step="any"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        {result.capture ? (
          <label>
            {t.traceOrigin}{" "}
            <input
              data-testid="aligned-origin"
              type="number"
              min={-3_600_000}
              max={86_400_000}
              step="any"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
            />
          </label>
        ) : null}
      </div>
      <p className="muted" role="status" data-testid="aligned-estimate">
        {result.alignment?.reliable
          ? `${t.estimatedLag} ${result.alignment.lagMs} ms`
          : nominalLag === null
            ? t.uncertainLag
            : `${t.replayNominalLag} ${nominalLag.toFixed(2)} ms`}
        {result.alignment
          ? ` · ${t.correlation} ${result.alignment.correlation.toFixed(2)} · ${t.peakSeparation} ${result.alignment.separation.toFixed(2)}`
          : ""}
      </p>
      {result.capture && (anchor === null || !overlap) ? (
        <p className="muted">{anchor === null ? t.traceOriginHint : t.noTraceOverlap}</p>
      ) : null}
      <div className="row">
        <button disabled={time >= duration} onClick={() => play("input")}>
          {playing === "input" ? t.pauseAudio : t.playInput}
        </button>
        <button disabled={!canPlayOutput && playing !== "output"} onClick={() => play("output")}>
          {playing === "output" ? t.pauseAudio : t.playOutput}
        </button>
        <label>
          {t.pitchScale}{" "}
          <select value={scale} onChange={(e) => setScale(e.target.value as PitchScale)}>
            <option value="hz">{t.linearFrequency}</option>
            <option value="log">{t.logFrequency}</option>
            <option value="note">{t.noteNames}</option>
          </select>
        </label>
      </div>
      <audio
        ref={setPlayer}
        onPause={() => setPlaying(null)}
        onEnded={() => setPlaying(null)}
        onTimeUpdate={(e) => {
          const player = e.currentTarget;
          if (!source.current || player.paused) return;
          const next = player.currentTime * 1000 - (source.current.role === "output" ? (lag ?? 0) : 0);
          setTime(Math.max(0, Math.min(duration, next)));
        }}
      />
      <AlignedPitchPlot
        lines={lines}
        first={start}
        hop={result.input.hop_ms}
        duration={duration}
        time={time}
        scale={scale}
        label={t.alignedPitch}
      />
      <label>
        {t.cursor} {(time / 1000).toFixed(3)} s{" "}
        <input
          type="range"
          min={0}
          max={duration}
          step="any"
          value={time}
          onChange={(e) => seek(Number(e.target.value))}
        />
      </label>
      <ul className="debug-legend">
        {lines.map((line) => (
          <li key={line.label}>
            <span
              style={{
                borderTopColor: `var(${line.color})`,
                borderTopStyle: line.dash.length ? "dashed" : "solid",
              }}
            />
            {line.label} · {pitchValue(line.values[frame])}
          </li>
        ))}
      </ul>
      <dl className="debug-values" data-testid="aligned-measurements">
        <div>
          <dt>{t.voicingAgreement}</dt>
          <dd>{summary?.voicingAgreement == null ? t.none : `${summary.voicingAgreement.toFixed(1)}%`}</dd>
        </div>
        <div>
          <dt>{t.voicedPairs}</dt>
          <dd>{summary ? `${summary.voiced} / ${summary.compared}` : t.none}</dd>
        </div>
        <div>
          <dt>{t.medianError}</dt>
          <dd>{cents(summary?.median)}</dd>
        </div>
        <div>
          <dt>{t.shiftErrorP95}</dt>
          <dd>{cents(summary?.p95)}</dd>
        </div>
        <div>
          <dt>{t.octaveCandidates}</dt>
          <dd>{summary?.voiced ? summary.octaves : t.none}</dd>
        </div>
        {result.capture ? (
          <>
            <div>
              <dt>{t.outputConditionError}</dt>
              <dd>{cents(conditionSummary?.median)}</dd>
            </div>
            <div>
              <dt>{t.coarsePitch}</dt>
              <dd>{Number.isFinite(streams.trace?.coarse[frame]) ? streams.trace?.coarse[frame] : t.none}</dd>
            </div>
          </>
        ) : null}
      </dl>
      <details onToggle={(event) => setShowVibrato(event.currentTarget.open)}>
        <summary>{t.vibratoTitle}</summary>
        <p className="muted">{t.vibratoGuide}</p>
        {vibrato ? (
          <>
            <p>
              {vibrato.from.toFixed(2)}–{vibrato.until.toFixed(2)} s
            </p>
            <div className="debug-table-scroll">
              <table data-testid="vibrato-measurements">
                <thead>
                  <tr>
                    <th>{t.vibratoSource}</th>
                    <th>{t.vibratoRate}</th>
                    <th>{t.vibratoDepth}</th>
                    <th>{t.vibratoFit}</th>
                  </tr>
                </thead>
                <tbody>
                  {vibrato.rows.map(({ label, measurement }) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>
                        {measurement
                          ? `${measurement.hz.toFixed(1)} Hz · ${measurement.periodMs.toFixed(0)} ms`
                          : t.none}
                      </td>
                      <td>{cents(measurement?.depth)}</td>
                      <td>{measurement ? `${Math.min(100, 100 * measurement.fit).toFixed(0)}%` : t.none}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted">{t.vibratoUnavailable}</p>
        )}
      </details>
      <p className="muted">{t.alignedLimits}</p>
    </section>
  );
}

export default function AlignedPitchPanel({
  onBack,
  initialFiles,
  allowLiveWaves,
}: {
  onBack: () => void;
  initialFiles?: PitchPairRequest;
  allowLiveWaves?: boolean;
}) {
  const t = debugText(useStore((s) => s.lang));
  const busy = useStore((s) => s.status?.state === "running" || s.status?.state === "loading");
  const [files, setFiles] = useState<Partial<PitchPairRequest>>(initialFiles ?? {});
  const [captureFiles, setCaptureFiles] = useState<LiveWavePair | null>(null);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [state, setState] = useState<JobState>("idle");
  const [result, setResult] = useState<PitchPair | null>(null);
  const task = useRef<Worker | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = useCallback(() => {
    clearTimeout(timeout.current);
    task.current?.terminate();
    task.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (busy && task.current) {
      stop();
      setState("idle");
    }
  }, [busy, stop]);

  const analyze = () => {
    const { input, output, trace } = files;
    if (!input || !output || busy || task.current) return;
    setResult(null);
    try {
      const worker = new Worker(new URL("./pitchPair.worker.ts", import.meta.url), { type: "module" });
      task.current = worker;
      setState("working");
      const finish = (status: JobState, data: PitchPair | null = null) => {
        if (task.current !== worker) return;
        stop();
        setState(status);
        setResult(data);
      };
      worker.onmessage = ({ data }: MessageEvent<PitchPairReply>) => {
        if ("error" in data) finish(data.error);
        else finish("idle", data.result);
      };
      worker.onerror = () => finish("wave");
      timeout.current = setTimeout(() => finish("timeout"), 25_000);
      worker.postMessage({ input, output, trace, profile: files.profile } satisfies PitchPairRequest);
    } catch {
      stop();
      setState("wave");
    }
  };
  const roles = { input: t.raw, output: t.output, trace: t.traceFile };
  return (
    <div className="stack">
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button disabled={busy || state === "working" || !files.input || !files.output} onClick={analyze}>
          {t.analyzeWav}
        </button>
        {state === "working" ? (
          <button
            onClick={() => {
              stop();
              setState("idle");
            }}
          >
            {t.stop}
          </button>
        ) : null}
      </div>
      <label>
        {t.analysisVoiceProfile}{" "}
        <select
          data-testid="aligned-profile"
          value={files.profile ?? "speech"}
          disabled={state === "working"}
          onChange={(event) => {
            setFiles({ ...files, profile: event.target.value === "singing" ? "singing" : "speech" });
            setResult(null);
            setState("idle");
          }}
        >
          <option value="speech">{t.analysisSpeech}</option>
          <option value="singing">{t.analysisSinging}</option>
        </select>
      </label>
      <p className="muted">{t.alignedFiles}</p>
      <p className="muted">{t.wavLimits}</p>
      {busy ? <p className="notice">{t.stopForAnalysis}</p> : null}
      {allowLiveWaves && (
        <LiveWaveRecorder
          canUse={!busy && state !== "working"}
          onUse={(pair) => {
            setCaptureFiles(pair);
            setFiles({ ...pair, profile: files.profile });
            setPickerVersion((version) => version + 1);
            setState("idle");
            setResult(null);
          }}
          onDelete={(pair) => {
            if (captureFiles !== pair) return;
            setCaptureFiles(null);
            setFiles((current) => ({
              ...current,
              input: current.input === pair.input ? undefined : current.input,
              output: current.output === pair.output ? undefined : current.output,
            }));
            setState("idle");
            setResult(null);
            stop();
          }}
        />
      )}
      {(["input", "output", "trace"] as const).map((role) => (
        <label className="debug-file" key={`${pickerVersion}-${role}`}>
          <span>{roles[role]}</span>
          <input
            type="file"
            accept={role === "trace" ? ".json" : ".wav,audio/wav"}
            data-testid={`aligned-${role}`}
            disabled={state === "working"}
            onChange={(e) => {
              setFiles({ ...files, [role]: e.target.files?.item(0) ?? undefined });
              setResult(null);
              setState("idle");
            }}
          />
          {files[role] &&
          (initialFiles?.[role] === files[role] ||
            (role !== "trace" && captureFiles?.[role] === files[role])) ? (
            <small className="muted">{files[role].name}</small>
          ) : null}
        </label>
      ))}
      {state === "working" ? <p role="status">{t.analyzing}</p> : null}
      {state === "wave" || state === "trace" || state === "timeout" ? (
        <p className="notice error" role="alert">
          {state === "wave" ? t.invalidWave : state === "trace" ? t.invalidTrace : t.analysisTimeout}
        </p>
      ) : null}
      {result && files.input && files.output ? (
        <Comparison result={result} input={files.input} output={files.output} />
      ) : null}
    </div>
  );
}
