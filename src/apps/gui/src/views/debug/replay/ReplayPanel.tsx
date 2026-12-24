import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ReplayF0Trace,
  ReplayFeatureFrame,
  ReplayLayer,
  ReplayManifest,
  ReplayMessage,
  ReplayOptions,
  ReplayQualityTrace,
  DebugCapabilities,
} from "../../../api/debug";
import { QUALITY_OFF, qualityOf } from "../../../quality";
import { client, useStore } from "../../../store";
import type { PitchPairRequest } from "../acoustics/pitchPair";
import type { AnalysisMode, WaveRole } from "../acoustics/protocol";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import RecordInput from "./RecordInput";
import LiveFormantSettings from "./LiveFormantSettings";
import { alignedReplayWave } from "./replayWave";

interface Take {
  id: number;
  wav: Blob;
  processed: Blob | null;
  manifest: ReplayManifest;
  trace: ReplayF0Trace | null;
  f0Requested: boolean;
  quality: ReplayQualityTrace | null;
  features: ReplayFeatureFrame[];
  featuresRequested: boolean;
  layer: ReplayLayer | null;
  layerRequested: boolean;
}

interface Job {
  worker?: Worker;
  socket?: WebSocket;
  timer?: ReturnType<typeof setTimeout>;
}

type Phase = "idle" | "reading" | "building" | "converting";
const AlignedPitchPanel = lazy(() => import("../acoustics/AlignedPitchPanel"));
const FeatureView = lazy(() => import("./FeatureView"));
const AdaptivePanel = lazy(() => import("./AdaptivePanel"));
const LayerView = lazy(() => import("./LayerView"));
const AcousticsPanel = lazy(() => import("../acoustics/AcousticsPanel"));
const ReplayPairPanel = lazy(() => import("./ReplayPairPanel"));
const QualityView = lazy(() => import("./QualityView"));
const HISTORY_KEY = "rvc-replay-experiments-v1";

function storedHistory(): ReplayManifest[] {
  try {
    const text = localStorage.getItem(HISTORY_KEY) ?? "[]";
    if (text.length > 500_000) return [];
    const rows = JSON.parse(text) as unknown;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter(
        (item) =>
          item?.schema_version === 1 &&
          typeof item?.description === "string" &&
          typeof item?.elapsed_ms === "number" &&
          typeof item?.settings?.model_id === "string",
      )
      .slice(-32) as ReplayManifest[];
  } catch {
    return [];
  }
}

export function ReplayAudio({
  file,
  takes,
  synchronize = true,
}: {
  file: File;
  takes: (Pick<Take, "id" | "wav" | "manifest"> & { volume?: number })[];
  synchronize?: boolean;
}) {
  const t = debugText(useStore((s) => s.lang));
  const audio = useRef<HTMLAudioElement>(null);
  const source = useRef<{ url: string; skip: number; blob: Blob } | null>(null);
  const setAudio = useCallback((element: HTMLAudioElement | null) => {
    if (!element) audio.current?.pause();
    audio.current = element;
  }, []);
  useEffect(
    () => () => {
      if (source.current) URL.revokeObjectURL(source.current.url);
    },
    [],
  );
  useEffect(() => {
    const current = source.current;
    if (current && current.blob !== file && !takes.some(({ wav }) => wav === current.blob)) {
      audio.current?.pause();
      audio.current?.removeAttribute("src");
      audio.current?.load();
      URL.revokeObjectURL(current.url);
      source.current = null;
    }
  }, [file, takes]);

  const play = (blob: Blob, skip: number, volume = 1) => {
    const player = audio.current;
    if (!player) return;
    player.volume = volume;
    if (source.current?.blob !== blob) {
      const time =
        synchronize && !player.ended ? Math.max(0, player.currentTime - (source.current?.skip ?? 0)) : 0;
      player.pause();
      if (source.current) URL.revokeObjectURL(source.current.url);
      const url = URL.createObjectURL(blob);
      source.current = { url, skip, blob };
      player.src = url;
      player.currentTime = time + skip;
    } else if (player.ended) {
      player.currentTime = skip;
    }
    void player.play().catch(() => {});
  };
  return (
    <div className="stack">
      <div className="row">
        <button onClick={() => play(file, 0)}>{t.playInput}</button>
        {takes.map(({ id, wav, manifest, volume }) => (
          <button key={id} onClick={() => play(wav, manifest.latency_samples / manifest.sample_rate, volume)}>
            {t.playOutput} {id}
          </button>
        ))}
      </div>
      <audio ref={setAudio} controls aria-label={t.replayPlayer} />
    </div>
  );
}

const overrides = [
  { key: "pitch_shift", label: "replayPitch", min: -48, max: 48, step: 0.1 },
  { key: "index_ratio", label: "replayIndexRatio", min: 0, max: 1, step: 0.01 },
  { key: "protect", label: "replayProtect", min: 0, max: 0.5, step: 0.01 },
] as const;
const windowOverrides = [
  { key: "chunk_sec", label: "replayChunk", min: 0.01, max: 2, step: 0.01 },
  { key: "context_sec", label: "replayContext", min: 0, max: 10, step: 0.01 },
] as const;

const qualityFlags = [
  { key: "coherent_chunks", label: "qualityCoherent" },
  { key: "steady_sola", label: "qualitySteady" },
  { key: "unvoiced_f0", label: "qualityUnvoiced" },
] as const;

export default function ReplayPanel({
  onBack,
  allowF0,
  allowFeatures,
  allowFormant,
  allowProcessed,
  allowWindow,
  allowQuality,
  layers,
}: {
  onBack: () => void;
  allowF0: boolean;
  allowFeatures: boolean;
  allowFormant: boolean;
  allowProcessed: boolean;
  allowWindow: boolean;
  allowQuality: boolean;
  layers?: DebugCapabilities["replay_layers"];
}) {
  const t = debugText(useStore((s) => s.lang));
  const connected = useStore((s) => s.connected);
  const busy = useStore((s) => s.status?.state === "running" || s.status?.state === "loading");
  const settings = useStore((s) => s.settings);
  const allowLiveFormant = useStore((s) => s.info?.capabilities.live_formant === true);
  const models = useStore((s) => s.models);
  const [file, setFile] = useState<File | null>(null);
  const [recorded, setRecorded] = useState<File | null>(null);
  const [recordingActive, setRecordingActive] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [backend, setBackend] = useState("");
  const [values, setValues] = useState({
    pitch_shift: "",
    index_ratio: "",
    protect: "",
    chunk_sec: "",
    context_sec: "",
  });
  const supportedOverrides = allowWindow ? [...overrides, ...windowOverrides] : overrides;
  const [formantShift, setFormantShift] = useState("0");
  const [captureProcessed, setCaptureProcessed] = useState(false);
  const [flags, setFlags] = useState({ coherent_chunks: "", steady_sola: "", unvoiced_f0: "" });
  const [adaptiveIndex, setAdaptiveIndex] = useState("");
  const [captureQuality, setCaptureQuality] = useState(false);
  const [qualityTake, setQualityTake] = useState<Take | null>(null);
  const [acoustics, setAcoustics] = useState<{
    mode: AnalysisMode;
    files: Partial<Record<WaveRole, File>>;
  } | null>(null);
  const [adaptive, setAdaptive] = useState<ReplayOptions | null>(null);
  const [layerId, setLayerId] = useState("");
  const [layerAt, setLayerAt] = useState("0");
  const [layerTake, setLayerTake] = useState<Take | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [percent, setPercent] = useState(0);
  const [takes, setTakes] = useState<Take[]>([]);
  const [pairBaseline, setPairBaseline] = useState<{ take: Take; source: File } | null>(null);
  const [pairCurrent, setPairCurrent] = useState<Take | null>(null);
  const [captureF0, setCaptureF0] = useState(false);
  const [comparison, setComparison] = useState<PitchPairRequest | null>(null);
  const [featureTake, setFeatureTake] = useState<Take | null>(null);
  const [captureFeatures, setCaptureFeatures] = useState(false);
  const [modelId, setModelId] = useState("");
  const [history, setHistory] = useState(storedHistory);
  const [showHistory, setShowHistory] = useState(false);
  const modelSettings = modelId ? models.find((model) => model.id === modelId)?.settings : settings?.model;
  const selectedModel = models.find((model) => model.id === (modelId || settings?.model_id));
  const selectedBackend = backend || settings?.global.backend;
  const supportedLayers =
    (selectedBackend === "cpu" || selectedBackend === "directml"
      ? layers?.[selectedBackend]
      : undefined
    )?.filter((layer) => (layer !== 12 && layer !== 13) || selectedModel?.has_f0 !== false) ?? [];
  const job = useRef<Job | null>(null);
  const nextId = useRef(1);
  // 同じ入力の試行があれば、どちらから開いても古い方を基準にする。再描画で聴き比べを止めないよう、同じ組を保つ
  const qualityPair = useMemo(() => {
    if (!qualityTake) return null;
    const [take, reference] = [
      qualityTake,
      ...takes.filter(
        ({ id, manifest }) =>
          id !== qualityTake.id && manifest.input_pcm_sha256 === qualityTake.manifest.input_pcm_sha256,
      ),
    ]
      .flatMap((item) => (item.quality ? [{ ...item, quality: item.quality }] : []))
      .sort((a, b) => b.id - a.id);
    return take ? { take, reference: reference ?? null } : null;
  }, [qualityTake, takes]);
  const clear = useCallback(() => {
    const current = job.current;
    job.current = null;
    clearTimeout(current?.timer);
    current?.worker?.terminate();
    current?.socket?.close();
  }, []);

  const stop = useCallback(() => {
    clear();
    setPhase("idle");
  }, [clear]);
  useEffect(() => clear, [clear]);
  useEffect(() => {
    if ((!connected || busy) && job.current) stop();
  }, [busy, connected, stop]);

  const start = (mode: "convert" | "optimize" | "compare" = "convert") => {
    if (!file || busy || !connected || recordingActive || job.current) return;
    const options: ReplayOptions = {};
    if (allowF0 && captureF0) options.capture_f0 = true;
    if (allowFeatures && captureFeatures) options.capture_features = true;
    if (allowFeatures && modelId) options.model_id = modelId;
    if (allowProcessed && captureProcessed) options.capture_processed = true;
    if (allowFormant && formantShift !== "") {
      const value = Number(formantShift);
      if (!Number.isFinite(value) || value < -3 || value > 3) {
        setError("invalid_argument");
        return;
      }
      options.formant_shift = value;
    }
    if (backend === "cpu" || backend === "directml") options.backend = backend;
    for (const { key, min, max } of supportedOverrides) {
      if (values[key] === "") continue;
      const value = Number(values[key]);
      if (!Number.isFinite(value) || value < min || value > max) {
        setError("invalid_argument");
        return;
      }
      options[key] = value;
    }
    if (allowQuality) {
      for (const { key } of qualityFlags) if (flags[key] !== "") options[key] = flags[key] === "on";
      if (adaptiveIndex !== "") {
        const value = Number(adaptiveIndex);
        if (!Number.isFinite(value) || value < 0 || value > 1) {
          setError("invalid_argument");
          return;
        }
        options.adaptive_index = value;
      }
    }
    if (mode === "optimize") {
      setAdaptive(options);
      return;
    }
    if (allowQuality && captureQuality) {
      options.capture_quality = true;
      if (allowF0) options.capture_f0 = true;
    }
    if (layerId !== "" && supportedLayers.includes(Number(layerId))) {
      const time = Number(layerAt);
      if (!Number.isFinite(time) || time < 0 || time >= 30) {
        setError("invalid_argument");
        return;
      }
      options.capture_layer = { layer: Number(layerId), at_ms: Math.round(1000 * time) };
    }
    if (mode === "compare") {
      const enabled = qualityOf({ ...qualityOf(modelSettings ?? {}), ...options });
      if (Object.values(enabled).every((value) => !value)) {
        setError("quality");
        return;
      }
      const after = { ...options, capture_quality: true, capture_f0: allowF0 };
      launch(file, { ...after, ...QUALITY_OFF }, () => launch(file, after, setQualityTake));
      return;
    }
    launch(file, options);
  };

  const launch = (file: File, options: ReplayOptions, done?: (take: Take) => void) => {
    if (job.current) return;
    const current: Job = {};
    job.current = current;
    setError("");
    setPercent(0);
    setPhase("reading");
    const fail = (code: string) => {
      if (job.current !== current) return;
      stop();
      setError(code);
    };
    current.timer = setTimeout(() => fail("timeout"), 205_000);
    try {
      const worker = new Worker(new URL("./replayInput.worker.ts", import.meta.url), { type: "module" });
      current.worker = worker;
      worker.onerror = () => fail("wave");
      worker.onmessage = ({ data }: MessageEvent<{ rate: number; pcm: ArrayBuffer } | { error: string }>) => {
        if (job.current !== current) return;
        worker.terminate();
        current.worker = undefined;
        if ("error" in data) {
          fail(data.error);
          return;
        }
        let socket: WebSocket;
        try {
          socket = client.openReplay();
        } catch {
          fail("network");
          return;
        }
        current.socket = socket;
        setPhase("building");
        let manifest: ReplayManifest | undefined;
        let trace: ReplayF0Trace | null = null;
        let quality: ReplayQualityTrace | null = null;
        let features: ReplayFeatureFrame[] = [];
        let layer: ReplayLayer | null = null;
        let hasProcessed = false;
        let output: Blob | null = null;
        socket.onopen = () => {
          if (job.current !== current) return;
          socket.send(JSON.stringify({ sample_rate: data.rate, options }));
          socket.send(data.pcm);
        };
        socket.onmessage = ({ data: reply }) => {
          if (job.current !== current) return;
          if (reply instanceof Blob) {
            const frames = output ? manifest?.input_frames : manifest?.output_frames;
            if (!manifest || frames === undefined || reply.size !== 56 + 4 * frames) {
              fail("network");
              return;
            }
            const wave = reply.slice(0, reply.size, "audio/wav");
            if (hasProcessed && !output) {
              output = wave;
              return;
            }
            const take: Take = {
              id: nextId.current++,
              wav: output ?? wave,
              processed: hasProcessed ? wave : null,
              manifest,
              trace,
              f0Requested: options.capture_f0 === true,
              quality,
              features,
              featuresRequested: options.capture_features === true,
              layer,
              layerRequested: options.capture_layer !== undefined,
            };
            stop();
            setTakes((previous) => [...previous.slice(-1), take]);
            done?.(take);
            return;
          }
          try {
            const message = JSON.parse(String(reply)) as ReplayMessage;
            if (message.type === "error") fail(message.code);
            else if (message.type === "result" && message.manifest.schema_version === 1) {
              manifest = message.manifest;
              trace = message.f0_trace ?? null;
              quality = message.quality ?? null;
              features = message.features ?? [];
              layer = message.layer ?? null;
              hasProcessed = message.processed_wave === true;
              if (hasProcessed !== (options.capture_processed === true)) fail("network");
            } else if (message.type === "progress" && message.progress.engine_ready) {
              setPhase("converting");
              setPercent(
                Math.floor((100 * message.progress.processed_frames) / message.progress.input_frames),
              );
            }
          } catch {
            fail("network");
          }
        };
        socket.onerror = () => fail("network");
        socket.onclose = () => fail("network");
      };
      worker.postMessage(file);
    } catch {
      fail("wave");
    }
  };

  const active = phase !== "idle";
  const errorText =
    error === "wave"
      ? t.invalidWave
      : error === "timeout"
        ? t.replayTimeout
        : error === "conflict" || error === "network"
          ? t.replayConflict
          : error === "unsupported"
            ? t.replayUnsupported
            : error === "invalid_argument"
              ? t.replayInvalid
              : error === "quality"
                ? t.qualityCompareNone
                : t.replayFailed;
  if (pairBaseline && pairCurrent && file) {
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <ReplayPairPanel
          baseline={pairBaseline.take}
          current={pairCurrent}
          file={file}
          modelNames={Object.fromEntries(models.map(({ id, name }) => [id, name]))}
          onBack={() => setPairCurrent(null)}
          onPitch={(shift) => {
            setValues((current) => ({ ...current, pitch_shift: String(shift) }));
            setPairCurrent(null);
          }}
        />
      </Suspense>
    );
  }
  if (adaptive && file) {
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <AdaptivePanel
          file={file}
          options={adaptive}
          onBack={() => setAdaptive(null)}
          onApply={(shift) => {
            setFormantShift(String(shift));
            setAdaptive(null);
          }}
        />
      </Suspense>
    );
  }
  if (comparison) {
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <AlignedPitchPanel onBack={() => setComparison(null)} initialFiles={comparison} />
      </Suspense>
    );
  }
  if (acoustics) {
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <AcousticsPanel
          mode={acoustics.mode}
          initialFiles={acoustics.files}
          onBack={() => setAcoustics(null)}
        />
      </Suspense>
    );
  }
  if (qualityPair && file) {
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <QualityView {...qualityPair} file={file} onBack={() => setQualityTake(null)} />
      </Suspense>
    );
  }
  if (layerTake?.layer) {
    const reference = takes.find(
      (take) =>
        take.id !== layerTake.id &&
        take.manifest.input_pcm_sha256 === layerTake.manifest.input_pcm_sha256 &&
        take.layer?.layer === layerTake.layer?.layer,
    );
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <LayerView
          layer={layerTake.layer}
          reference={reference?.layer ?? null}
          onBack={() => setLayerTake(null)}
        />
      </Suspense>
    );
  }
  if (featureTake) {
    const reference = takes.find(
      (take) =>
        take.id !== featureTake.id &&
        take.manifest.backend === featureTake.manifest.backend &&
        take.manifest.settings.global.precision === featureTake.manifest.settings.global.precision &&
        take.manifest.input_pcm_sha256 === featureTake.manifest.input_pcm_sha256,
    );
    return (
      <Suspense fallback={<p role="status">{t.loading}</p>}>
        <FeatureView
          frames={featureTake.features}
          reference={reference?.features}
          onBack={() => setFeatureTake(null)}
        />
      </Suspense>
    );
  }

  const saveHistory = (rows: ReplayManifest[]) => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(rows));
      setHistory(rows);
    } catch {
      setError("storage");
    }
  };
  const selectFile = (next: File | null) => {
    setFile(next);
    setTakes([]);
    nextId.current = 1;
    setError("");
  };
  const enabledLabels = ({ settings }: ReplayManifest) => {
    const options = qualityOf(settings.model ?? {});
    const labels = qualityFlags.filter(({ key }) => options[key]).map(({ label }): string => t[label]);
    if (options.adaptive_index > 0) labels.push(`${t.qualityAdaptive} ${options.adaptive_index}`);
    return labels;
  };
  const compareAcoustics = async (take: Take, mode: AnalysisMode) => {
    if (!file) return;
    try {
      const files = {
        raw: file,
        processed: take.processed
          ? new File([take.processed], "rvc-hubert-input.wav", { type: "audio/wav" })
          : undefined,
        output: await alignedReplayWave(take),
      };
      setAcoustics({ mode, files });
    } catch {
      setError("wave");
    }
  };

  return (
    <section className="stack">
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          disabled={
            !file || !(modelId || settings?.model_id) || !connected || busy || active || recordingActive
          }
          onClick={() => start()}
          data-testid="replay-start"
        >
          {t.replayRun}
        </button>
        {allowFormant && allowFeatures ? (
          <button
            onClick={() => start("optimize")}
            disabled={
              !file || !(modelId || settings?.model_id) || !connected || busy || active || recordingActive
            }
            data-testid="adaptive-open"
          >
            {t.adaptiveTitle}
          </button>
        ) : null}
        {allowQuality ? (
          <button
            onClick={() => start("compare")}
            disabled={
              !file || !(modelId || settings?.model_id) || !connected || busy || active || recordingActive
            }
            data-testid="quality-compare"
          >
            {t.qualityCompare}
          </button>
        ) : null}
        {active ? <button onClick={stop}>{t.replayCancel}</button> : null}
        {allowFeatures ? (
          <button onClick={() => setShowHistory(!showHistory)}>{t.replayHistory}</button>
        ) : null}
      </div>
      <p className="muted">{t.replayLimits}</p>
      {busy ? <p className="notice">{t.replayStopLive}</p> : null}
      {!(modelId || settings?.model_id) ? <p className="muted">{t.replaySelectModel}</p> : null}
      {allowLiveFormant && (
        <LiveFormantSettings
          key={settings?.model_id}
          replayShift={modelId && modelId !== settings?.model_id ? null : formantShift}
        />
      )}
      <label className="debug-file">
        <span>{t.raw}</span>
        <input
          ref={fileInput}
          type="file"
          accept=".wav,audio/wav"
          disabled={active || recordingActive}
          data-testid="replay-file"
          onChange={(e) => {
            setRecorded(null);
            selectFile(e.target.files?.item(0) ?? null);
          }}
        />
      </label>
      <RecordInput
        disabled={active}
        onActive={setRecordingActive}
        recording={recorded}
        onRecord={(capture) => {
          if (fileInput.current) fileInput.current.value = "";
          setRecorded(capture);
          selectFile(capture);
        }}
        onDelete={() => {
          if (pairBaseline?.source === recorded) setPairBaseline(null);
          setRecorded(null);
          selectFile(null);
        }}
      />
      {pairBaseline && (
        <div className="row" data-testid="replay-pair-pinned">
          <span>
            {t.replayPairPinned} · {pairBaseline.source.name}
          </span>
          <button onClick={() => setPairBaseline(null)}>{t.replayPairClear}</button>
        </div>
      )}
      <div className="row">
        {allowFeatures ? (
          <label>
            {t.replayModel}{" "}
            <select value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={active}>
              <option value="">{t.currentModel}</option>
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          {t.replayBackend}{" "}
          <select
            value={backend}
            onChange={(e) => setBackend(e.target.value)}
            disabled={active}
            data-testid="replay-backend"
          >
            <option value="">
              {t.replaySaved} ({settings?.global.backend ?? t.none})
            </option>
            <option value="cpu">CPU</option>
            <option value="directml">DirectML</option>
          </select>
        </label>
        {supportedOverrides.map(({ key, label, min, max, step }) => (
          <label key={key}>
            {t[label]}{" "}
            <input
              type="number"
              min={min}
              max={max}
              step={step}
              value={values[key]}
              disabled={active}
              placeholder={String(modelSettings?.[key] ?? t.none)}
              data-testid={`replay-${key}`}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          </label>
        ))}
        {allowFormant ? (
          <label>
            {t.replayFormant}{" "}
            <input
              type="number"
              min={-3}
              max={3}
              step={0.25}
              value={formantShift}
              placeholder="0"
              disabled={active}
              data-testid="replay-formant"
              onChange={(e) => setFormantShift(e.target.value)}
            />
          </label>
        ) : null}
      </div>
      {allowQuality ? (
        <div className="row" data-testid="replay-quality-options">
          {qualityFlags.map(({ key, label }) => (
            <label key={key}>
              {t[label]}{" "}
              <select
                value={flags[key]}
                disabled={active}
                data-testid={`replay-${key}`}
                onChange={(e) => setFlags({ ...flags, [key]: e.target.value })}
              >
                <option value="">
                  {t.replaySaved} ({modelSettings?.[key] ? t.qualityOn : t.qualityOff})
                </option>
                <option value="on">{t.qualityOn}</option>
                <option value="off">{t.qualityOff}</option>
              </select>
            </label>
          ))}
          <label>
            {t.qualityAdaptive}{" "}
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={adaptiveIndex}
              disabled={active}
              placeholder={String(modelSettings?.adaptive_index ?? 0)}
              data-testid="replay-adaptive_index"
              onChange={(e) => setAdaptiveIndex(e.target.value)}
            />
          </label>
        </div>
      ) : null}
      {allowQuality ? (
        <label>
          <input
            type="checkbox"
            checked={captureQuality}
            disabled={active}
            data-testid="replay-capture-quality"
            onChange={(e) => setCaptureQuality(e.target.checked)}
          />{" "}
          {t.qualityCapture}
        </label>
      ) : null}
      {allowF0 ? (
        <label>
          <input
            type="checkbox"
            checked={captureF0}
            disabled={active}
            data-testid="replay-capture-f0"
            onChange={(e) => setCaptureF0(e.target.checked)}
          />{" "}
          {t.replayCaptureF0}
        </label>
      ) : null}
      {allowProcessed ? (
        <label>
          <input
            type="checkbox"
            checked={captureProcessed}
            disabled={active}
            onChange={(event) => setCaptureProcessed(event.target.checked)}
            data-testid="replay-capture-processed"
          />{" "}
          {t.replayCaptureProcessed}
        </label>
      ) : null}
      {layers ? (
        <div className="stack">
          <div className="row">
            <label>
              {t.layerTitle}{" "}
              <select
                value={supportedLayers.includes(Number(layerId)) ? layerId : ""}
                onChange={(event) => setLayerId(event.target.value)}
                disabled={active || !supportedLayers.length}
                data-testid="replay-layer"
              >
                <option value="">{t.layerOff}</option>
                {supportedLayers.map((layer) => (
                  <option key={layer} value={layer}>
                    {layer < 12
                      ? `HuBERT ${layer + 1}`
                      : [
                          "RMVPE log-mel",
                          "RMVPE salience",
                          "Synth encoder",
                          "Synth flow",
                          "Synth generator pre",
                        ][layer - 12]}
                  </option>
                ))}
              </select>
            </label>
            {layerId !== "" && supportedLayers.includes(Number(layerId)) ? (
              <label>
                {t.layerAt}{" "}
                <input
                  type="number"
                  min={0}
                  max={29.999}
                  step={0.1}
                  value={layerAt}
                  disabled={active}
                  onChange={(event) => setLayerAt(event.target.value)}
                />
              </label>
            ) : null}
          </div>
          <p className="muted">{t.layerSupport}</p>
        </div>
      ) : null}
      {allowFeatures ? (
        <label>
          <input
            type="checkbox"
            checked={captureFeatures}
            onChange={(e) => setCaptureFeatures(e.target.checked)}
            disabled={active}
            data-testid="replay-capture-features"
          />{" "}
          {t.featureCapture}
        </label>
      ) : null}
      {active ? (
        <div className="row" role="status">
          <span>
            {phase === "reading"
              ? t.replayReading
              : phase === "building"
                ? t.replayBuilding
                : t.replayConverting}
          </span>
          {phase === "converting" ? <progress value={percent} max={100} /> : null}
        </div>
      ) : null}
      {error ? (
        <p className="notice error" role="alert">
          {error === "storage" ? t.replayStorageError : errorText}
        </p>
      ) : null}
      {file && takes.length ? (
        <>
          <ReplayAudio file={file} takes={takes} />
          <p className="muted">{t.replayPlayback}</p>
          {takes.map((take) => {
            const {
              id,
              wav,
              manifest,
              trace,
              f0Requested,
              quality,
              features,
              featuresRequested,
              layer,
              layerRequested,
            } = take;
            return (
              <section key={id} className="stack" data-testid="replay-take">
                <h3>
                  {t.replayTake} {id}
                </h3>
                <p>
                  {models.find((model) => model.id === manifest.settings.model_id)?.name ??
                    manifest.settings.model_id}{" "}
                  · {manifest.description} · {manifest.sample_rate} Hz ·{" "}
                  {(manifest.output_frames / manifest.sample_rate).toFixed(2)} s
                </p>
                <div className="row muted" data-testid="replay-take-settings">
                  {manifest.settings.model ? (
                    <span>
                      {t.replayChunk} {manifest.settings.model.chunk_sec} · {t.replayContext}{" "}
                      {manifest.settings.model.context_sec}
                    </span>
                  ) : null}
                  {manifest.formant_shift !== undefined ? (
                    <span>
                      {t.replayFormant} {manifest.formant_shift}
                    </span>
                  ) : null}
                  <span>
                    {t.replayPitch}{" "}
                    {manifest.has_f0 ? (manifest.settings.model?.pitch_shift ?? t.none) : t.none}
                  </span>
                  <span>
                    {t.replayIndexRatio}{" "}
                    {manifest.index_revision !== null
                      ? (manifest.settings.model?.index_ratio ?? t.none)
                      : t.none}
                  </span>
                  <span>
                    {t.replayProtect}{" "}
                    {manifest.has_f0 && manifest.index_revision !== null
                      ? (manifest.settings.model?.protect ?? t.none)
                      : t.none}
                  </span>
                </div>
                {allowQuality ? (
                  <p className="muted" data-testid="replay-take-quality">
                    {enabledLabels(manifest).join(" · ") || t.qualityNone}
                  </p>
                ) : null}
                <p className="muted">
                  {t.buildTime} {manifest.build_ms.toFixed(1)} ms · {t.replayTotalProcessing}{" "}
                  {manifest.process_ms.toFixed(1)} ms
                  {manifest.formant_ms
                    ? ` · ${t.replayFormantTime} ${manifest.formant_ms.toFixed(1)} ms`
                    : ""}
                </p>
                <div className="row">
                  <button onClick={() => saveBlob(wav, `rvc-replay-${id}.wav`)}>{t.replaySaveWav}</button>
                  {take.processed && (
                    <button
                      onClick={() => take.processed && saveBlob(take.processed, `rvc-hubert-input-${id}.wav`)}
                    >
                      {t.replaySaveProcessed}
                    </button>
                  )}
                  <button disabled={active} onClick={() => void compareAcoustics(take, "spectrogram")}>
                    {t.replayCompareSpectrogram}
                  </button>
                  <button disabled={active} onClick={() => void compareAcoustics(take, "formants")}>
                    {t.replayCompareFormants}
                  </button>
                  {layer && (
                    <button
                      data-testid="replay-view-layer"
                      disabled={active}
                      onClick={() => setLayerTake(take)}
                    >
                      {t.layerTitle}
                    </button>
                  )}
                  <button
                    onClick={() =>
                      saveBlob(
                        new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }),
                        `rvc-replay-${id}.json`,
                      )
                    }
                  >
                    {t.saveJson}
                  </button>
                  {trace ? (
                    <>
                      <button
                        onClick={() =>
                          saveBlob(
                            new Blob([JSON.stringify(trace)], { type: "application/json" }),
                            `rvc-replay-${id}-f0.json`,
                          )
                        }
                      >
                        {t.replaySaveF0}
                      </button>
                      <button
                        disabled={active}
                        data-testid="replay-compare-f0"
                        onClick={() =>
                          setComparison({
                            input: file,
                            output: new File([wav], `rvc-replay-${id}.wav`, { type: "audio/wav" }),
                            trace: new File([JSON.stringify(trace)], `rvc-replay-${id}-f0.json`, {
                              type: "application/json",
                            }),
                          })
                        }
                      >
                        {t.alignedPitch}
                      </button>
                    </>
                  ) : null}
                  {quality ? (
                    <button
                      disabled={active}
                      data-testid="replay-view-quality"
                      onClick={() => setQualityTake(take)}
                    >
                      {t.qualityTitle}
                    </button>
                  ) : null}
                  {features.length ? (
                    <button
                      disabled={active}
                      data-testid="replay-view-features"
                      onClick={() => setFeatureTake(take)}
                    >
                      {t.featureView}
                    </button>
                  ) : null}
                  {allowFeatures && (
                    <>
                      {pairBaseline?.take !== take && (
                        <button
                          disabled={active}
                          data-testid="replay-pair-pin"
                          onClick={() => setPairBaseline({ take, source: file })}
                        >
                          {t.replayPairPin}
                        </button>
                      )}
                      {pairBaseline && pairBaseline.take !== take && (
                        <button
                          disabled={active}
                          data-testid="replay-pair-open"
                          onClick={() => setPairCurrent(take)}
                        >
                          {t.replayPairOpen}
                        </button>
                      )}
                    </>
                  )}
                  {allowFeatures ? (
                    <button onClick={() => saveHistory([...history, manifest].slice(-32))}>
                      {t.replaySaveHistory}
                    </button>
                  ) : null}
                </div>
                {layerRequested && !layer ? <p className="muted">{t.layerMissing}</p> : null}
                {f0Requested && !trace ? <p className="muted">{t.replayF0Unavailable}</p> : null}
                {featuresRequested && !features.length ? (
                  <p className="muted">{t.featureUnavailable}</p>
                ) : null}
              </section>
            );
          })}
        </>
      ) : null}
      {showHistory ? (
        <section className="stack">
          <h3>{t.replayHistory}</h3>
          {!history.length ? (
            <p>{t.none}</p>
          ) : (
            <>
              <div className="row">
                <button
                  onClick={() =>
                    saveBlob(
                      new Blob([JSON.stringify(history, null, 2)], { type: "application/json" }),
                      "rvc-experiments.json",
                    )
                  }
                >
                  {t.saveJson}
                </button>
                <button onClick={() => saveHistory([])}>{t.clear}</button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>{t.replayModel}</th>
                    <th>{t.backend}</th>
                    <th>{t.replayPitch}</th>
                    <th>{t.replayIndexRatio}</th>
                    <th>{t.elapsed}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((row, i) => (
                    <tr key={i}>
                      <td>{row.settings.model_id}</td>
                      <td>{row.backend}</td>
                      <td>{row.settings.model?.pitch_shift}</td>
                      <td>{row.settings.model?.index_ratio}</td>
                      <td>{row.elapsed_ms.toFixed(1)} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      ) : null}
    </section>
  );
}
