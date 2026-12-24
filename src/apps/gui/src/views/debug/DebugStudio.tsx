import { lazy, Suspense, useEffect, useState } from "react";
import type { DebugCapabilities, DebugChannel, DebugRingOccupancy, DebugSample } from "../../api/debug";
import { Dialog } from "../../components/Dialog";
import { client, useStore } from "../../store";
import { saveCapture } from "./export";
import { PitchComparison } from "./PitchComparison";
import { debugText } from "./strings";
import { Timeline } from "./Timeline";
import { useCapture } from "./useCapture";
import type { AnalysisMode } from "./acoustics/protocol";
import { nativeAvailable } from "./live/bridge";

const channels: DebugChannel[] = ["performance", "buffers", "pitch"];
const AcousticPanel = lazy(() => import("./acoustics/AcousticsPanel"));
const AlignedPitchPanel = lazy(() => import("./acoustics/AlignedPitchPanel"));
const ReplayPanel = lazy(() => import("./replay/ReplayPanel"));
const IndexExplorer = lazy(() => import("./index/IndexExplorer"));
const LiveLauncher = lazy(() => import("./live/Launcher"));

export function Measurements({ sample, chunkMs }: { sample: DebugSample; chunkMs: number }) {
  const t = debugText(useStore((s) => s.lang));
  const metrics = sample.snapshot;
  if (metrics.channel === "pitch") return null;
  const time = (ms: number | null) => (ms === null ? t.none : `${ms.toFixed(2)} ms`);
  const count = (n: number | null) => n?.toLocaleString() ?? t.none;
  const occupancy = (ring: DebugRingOccupancy | null | undefined) =>
    ring
      ? `${((100 * ring.frames) / ring.capacity_frames).toFixed(1)}% · ${ring.frames} / ${ring.capacity_frames} · ${ring.sample_rate} Hz`
      : t.none;
  const rows =
    metrics.channel === "performance"
      ? [
          [t.processing, time(metrics.timings?.last_ms ?? null)],
          ["P50", time(metrics.timings?.p50_ms ?? null)],
          ["P95", time(metrics.timings?.p95_ms ?? null)],
          ["P99", time(metrics.timings?.p99_ms ?? null)],
          [
            t.realTimeFactor,
            metrics.timings && chunkMs > 0 ? (metrics.timings.last_ms / chunkMs).toFixed(3) : t.none,
          ],
          [t.blocks, count(metrics.timings?.window_blocks ?? null)],
          [t.index, time(metrics.timings?.index_ms ?? null)],
          [t.resample, time(metrics.timings?.resample_ms ?? null)],
          [t.gate, time(metrics.timings?.stages?.noise_gate_ms ?? null)],
          ["HuBERT", time(metrics.timings?.stages?.hubert_ms ?? null)],
          ["RMVPE", time(metrics.timings?.stages?.f0_ms ?? null)],
          [t.synthesis, time(metrics.timings?.stages?.synth_ms ?? null)],
          [t.deadlineMisses, count(metrics.timings?.deadline_misses ?? null)],
        ]
      : [
          [t.deviceInput, time(metrics.queues.device_input_ms)],
          [t.streamInput, time(metrics.queues.stream_input_ms)],
          [t.deviceOutput, time(metrics.queues.device_output_ms)],
          [t.inputOccupancy, occupancy(metrics.queues.device_input)],
          [t.outputOccupancy, occupancy(metrics.queues.device_output)],
          [t.deviceInputDrop, time(metrics.queues.input_dropped_ms)],
          [t.streamInputDrop, time(metrics.queues.stream_dropped_ms)],
          [t.deviceInputOverruns, count(metrics.queues.device_input_overruns)],
          [t.deviceOutputUnderruns, count(metrics.queues.device_output_underruns)],
          [t.monitorUnderruns, count(metrics.queues.monitor_underruns)],
          [t.monitorOverruns, count(metrics.queues.monitor_overruns)],
        ];
  return (
    <dl className="debug-values" data-testid="debug-measurements">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CaptureEvents({ samples }: { samples: DebugSample[] }) {
  const t = debugText(useStore((s) => s.lang));
  const events: { time: number; label: string; delta: number; unit: string }[] = [];
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1]?.snapshot;
    const sample = samples[i];
    if (!previous || !sample) continue;
    const current = sample.snapshot;
    const time = sample.elapsed_ms;
    const event = (before: number | null, after: number | null, label: string, unit = "") => {
      if (before !== null && after !== null && after > before)
        events.push({ time, label, delta: after - before, unit });
    };
    if (current.channel === "performance" && previous.channel === "performance") {
      event(
        previous.timings?.deadline_misses ?? null,
        current.timings?.deadline_misses ?? null,
        t.deadlineMisses,
      );
    } else if (current.channel === "buffers" && previous.channel === "buffers") {
      event(previous.queues.input_dropped_ms, current.queues.input_dropped_ms, t.deviceInputDrop, " ms");
      event(previous.queues.stream_dropped_ms, current.queues.stream_dropped_ms, t.streamInputDrop, " ms");
      event(
        previous.queues.device_input_overruns,
        current.queues.device_input_overruns,
        t.deviceInputOverruns,
      );
      event(previous.queues.monitor_overruns, current.queues.monitor_overruns, t.monitorOverruns);
      event(
        previous.queues.device_output_underruns,
        current.queues.device_output_underruns,
        t.deviceOutputUnderruns,
      );
      event(previous.queues.monitor_underruns, current.queues.monitor_underruns, t.monitorUnderruns);
    }
  }
  if (!events.length) return null;
  return (
    <section className="stack">
      <h3>{t.observedChanges}</h3>
      <ul className="debug-events">
        {events
          .slice(-10)
          .reverse()
          .map((e) => (
            <li key={`${e.time}-${e.label}`}>
              {(e.time / 1000).toFixed(1)} s · {e.label} +{Number(e.delta.toFixed(2))}
              {e.unit}
            </li>
          ))}
      </ul>
    </section>
  );
}

function CapturePanel({ channel, onBack }: { channel: DebugChannel; onBack: () => void }) {
  const t = debugText(useStore((s) => s.lang));
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => s.status?.state === "running");
  const engine = useStore((s) => s.status?.engine);
  const passthrough = useStore((s) => s.settings?.global.passthrough);
  const browser = useStore((s) => (s.net.running ? s.net.stats : null));
  const { state, context, sample, history, start, stop, clear } = useCapture(channel, connected);
  const capturing = state === "active" || state === "connecting";
  const samples = history.values();
  const chunkMs = (context?.engine.chunk_sec ?? 0) * 1000;
  const pitchUnavailable =
    channel === "pitch" &&
    running &&
    (!engine?.has_f0 || (engine.backend !== "cpu" && engine.backend !== "directml") || passthrough);
  const reason = {
    idle: null,
    connecting: null,
    active: null,
    error: t.captureError,
    disconnected: t.disconnected,
    stream_changed: t.streamChanged,
    session_limit: t.sessionLimit,
  }[state];
  return (
    <>
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        {capturing ? (
          <button onClick={stop} data-testid="debug-stop">
            {t.stop}
          </button>
        ) : (
          <button
            onClick={start}
            disabled={!running || !connected || pitchUnavailable}
            data-testid="debug-start"
          >
            {t.start}
          </button>
        )}
        <button onClick={clear} disabled={!sample}>
          {t.clear}
        </button>
        {context && sample ? (
          <>
            <button onClick={() => saveCapture("csv", context, samples)}>{t.saveCsv}</button>
            <button onClick={() => saveCapture("json", context, samples)}>{t.saveJson}</button>
          </>
        ) : null}
      </div>
      {pitchUnavailable ? (
        <p className="muted" role="status">
          {t.pitchUnavailable}
        </p>
      ) : reason ? (
        <p className="notice" role="status">
          {reason}
        </p>
      ) : !running ? (
        <p className="muted">{t.startConversion}</p>
      ) : capturing && !sample ? (
        <p className="muted">{channel === "pitch" ? t.pitchWaiting : t.waiting}</p>
      ) : null}
      {context ? (
        <dl className="debug-values debug-summary">
          <div>
            <dt>{t.backend}</dt>
            <dd>{context.engine.description}</dd>
          </div>
          <div>
            <dt>{t.chunk}</dt>
            <dd>{Math.round(chunkMs)} ms</dd>
          </div>
          <div>
            <dt>{t.buildTime}</dt>
            <dd>{context.engine.build_ms.toFixed(1)} ms</dd>
          </div>
          <div>
            <dt>{t.elapsed}</dt>
            <dd>{sample ? `${(sample.elapsed_ms / 1000).toFixed(1)} s` : t.none}</dd>
          </div>
          <div>
            <dt>{t.samples}</dt>
            <dd>{history.length}</dd>
          </div>
        </dl>
      ) : null}
      {channel === "pitch" ? (
        <PitchComparison samples={samples} shift={context?.settings.model?.pitch_shift} />
      ) : (
        <>
          <Timeline samples={samples} />
          {sample ? <Measurements sample={sample} chunkMs={chunkMs} /> : null}
          <CaptureEvents samples={samples} />
        </>
      )}
      {capturing && context && browser && channel === "buffers" ? (
        <dl className="debug-values">
          <div>
            <dt>{t.browserBatch}</dt>
            <dd>{browser.captureBatchMs.toFixed(1)} ms</dd>
          </div>
          <div>
            <dt>{t.browserQueue}</dt>
            <dd>{browser.playQueueMs.toFixed(1)} ms</dd>
          </div>
          <div>
            <dt>{t.browserRtt}</dt>
            <dd>{browser.frames ? `${browser.rttMs.toFixed(1)} ms` : t.none}</dd>
          </div>
        </dl>
      ) : null}
    </>
  );
}

export default function DebugStudio({ onClose }: { onClose: () => void }) {
  const t = debugText(useStore((s) => s.lang));
  const [capabilities, setCapabilities] = useState<DebugCapabilities | null | undefined>(undefined);
  const [channel, setChannel] = useState<
    DebugChannel | AnalysisMode | "alignedPitch" | "replay" | "indexExplorer" | null
  >(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let closed = false;
    void client.debugCapabilities().then(
      (result) => {
        if (!closed) setCapabilities(result.schema_version === 1 ? result : null);
      },
      () => {
        if (!closed) setCapabilities(null);
      },
    );
    return () => {
      closed = true;
    };
  }, []);

  return (
    <Dialog title={live ? "Live Debug Workspace" : channel ? t[channel] : t.title} onClose={onClose} wide>
      {live ? (
        <Suspense fallback={<p role="status">{t.loading}</p>}>
          <button onClick={() => setLive(false)}>{t.back}</button>
          <LiveLauncher />
        </Suspense>
      ) : channel === "indexExplorer" ? (
        <Suspense fallback={<p role="status">{t.loading}</p>}>
          <IndexExplorer onBack={() => setChannel(null)} />
        </Suspense>
      ) : channel === "replay" ? (
        <Suspense fallback={<p role="status">{t.loading}</p>}>
          <ReplayPanel
            onBack={() => setChannel(null)}
            allowF0={capabilities?.replay_f0 === true}
            allowFeatures={capabilities?.replay_features === true}
            allowFormant={capabilities?.replay_formant === true}
            allowProcessed={capabilities?.replay_processed_wave === true}
            allowWindow={capabilities?.replay_window === true}
            allowQuality={capabilities?.replay_quality === true}
            layers={capabilities?.replay_layers}
          />
        </Suspense>
      ) : channel === "alignedPitch" ? (
        <Suspense fallback={<p role="status">{t.loading}</p>}>
          <AlignedPitchPanel
            onBack={() => setChannel(null)}
            allowLiveWaves={capabilities?.live_waves === true}
          />
        </Suspense>
      ) : channel === "spectrogram" || channel === "formants" ? (
        <Suspense fallback={<p role="status">{t.loading}</p>}>
          <AcousticPanel key={channel} mode={channel} onBack={() => setChannel(null)} />
        </Suspense>
      ) : channel ? (
        <CapturePanel key={channel} channel={channel} onBack={() => setChannel(null)} />
      ) : (
        <>
          <div className="row">
            {nativeAvailable && capabilities?.live_workspace?.version === 1 && (
              <button onClick={() => setLive(true)} data-testid="debug-live-workspace">
                Live Debug Workspace
              </button>
            )}
            {channels
              .filter((item) => capabilities?.channels.includes(item))
              .map((item) => (
                <button key={item} onClick={() => setChannel(item)} data-testid={`debug-${item}`}>
                  {t[item]}
                </button>
              ))}
            <button onClick={() => setChannel("spectrogram")} data-testid="debug-spectrogram">
              {t.spectrogram}
            </button>
            <button onClick={() => setChannel("formants")} data-testid="debug-formants">
              {t.formants}
            </button>
            <button onClick={() => setChannel("alignedPitch")} data-testid="debug-aligned-pitch">
              {t.alignedPitch}
            </button>
            {capabilities?.replay ? (
              <button onClick={() => setChannel("replay")} data-testid="debug-replay">
                {t.replay}
              </button>
            ) : null}
            {capabilities?.index_explorer ? (
              <button onClick={() => setChannel("indexExplorer")} data-testid="debug-index-explorer">
                {t.indexExplorer}
              </button>
            ) : null}
          </div>
          {!capabilities ? <p role="status">{capabilities === null ? t.unavailable : t.loading}</p> : null}
        </>
      )}
    </Dialog>
  );
}
