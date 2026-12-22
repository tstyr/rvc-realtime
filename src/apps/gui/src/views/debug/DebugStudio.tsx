import { useEffect, useState } from "react";
import type { DebugCapabilities, DebugChannel, DebugSample } from "../../api/debug";
import { Dialog } from "../../components/Dialog";
import { client, useStore } from "../../store";
import { debugText } from "./strings";
import { useCapture } from "./useCapture";

const channels: DebugChannel[] = ["performance", "buffers"];

function Measurements({ sample }: { sample: DebugSample }) {
  const t = debugText(useStore((s) => s.lang));
  const metrics = sample.snapshot;
  const time = (ms: number | null) => (ms === null ? t.none : `${ms.toFixed(2)} ms`);
  const count = (n: number | null) => n?.toLocaleString() ?? t.none;
  const rows =
    metrics.channel === "performance"
      ? [
          [t.processing, time(metrics.timings?.last_ms ?? null)],
          ["P50", time(metrics.timings?.p50_ms ?? null)],
          ["P95", time(metrics.timings?.p95_ms ?? null)],
          ["P99", time(metrics.timings?.p99_ms ?? null)],
          [t.blocks, count(metrics.timings?.window_blocks ?? null)],
          [t.index, time(metrics.timings?.index_ms ?? null)],
          [t.resample, time(metrics.timings?.resample_ms ?? null)],
          [t.deadlineMisses, count(metrics.timings?.deadline_misses ?? null)],
        ]
      : [
          [t.deviceInput, time(metrics.queues.device_input_ms)],
          [t.streamInput, time(metrics.queues.stream_input_ms)],
          [t.deviceOutput, time(metrics.queues.device_output_ms)],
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

function CapturePanel({ channel, onBack }: { channel: DebugChannel; onBack: () => void }) {
  const t = debugText(useStore((s) => s.lang));
  const connected = useStore((s) => s.connected);
  const running = useStore((s) => s.status?.state === "running");
  const { state, context, sample, history, start, stop, clear } = useCapture(channel, connected);
  const capturing = state === "active" || state === "connecting";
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
          <button onClick={start} disabled={!running || !connected} data-testid="debug-start">
            {t.start}
          </button>
        )}
        <button onClick={clear} disabled={!sample}>
          {t.clear}
        </button>
      </div>
      {reason ? (
        <p className="notice" role="status">
          {reason}
        </p>
      ) : !running ? (
        <p className="muted">{t.startConversion}</p>
      ) : capturing && !sample ? (
        <p className="muted">{t.waiting}</p>
      ) : null}
      {context ? (
        <dl className="debug-values">
          <div>
            <dt>{t.backend}</dt>
            <dd>{context.engine.description}</dd>
          </div>
          <div>
            <dt>{t.chunk}</dt>
            <dd>{Math.round(context.engine.chunk_sec * 1000)} ms</dd>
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
      {sample ? <Measurements sample={sample} /> : null}
    </>
  );
}

export default function DebugStudio({ onClose }: { onClose: () => void }) {
  const t = debugText(useStore((s) => s.lang));
  const [capabilities, setCapabilities] = useState<DebugCapabilities | null | undefined>(undefined);
  const [channel, setChannel] = useState<DebugChannel | null>(null);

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
    <Dialog title={channel ? t[channel] : t.title} onClose={onClose} wide>
      {channel ? (
        <CapturePanel key={channel} channel={channel} onBack={() => setChannel(null)} />
      ) : capabilities ? (
        <div className="row">
          {channels
            .filter((item) => capabilities.channels.includes(item))
            .map((item) => (
              <button key={item} onClick={() => setChannel(item)} data-testid={`debug-${item}`}>
                {t[item]}
              </button>
            ))}
        </div>
      ) : (
        <p role="status">{capabilities === null ? t.unavailable : t.loading}</p>
      )}
    </Dialog>
  );
}
