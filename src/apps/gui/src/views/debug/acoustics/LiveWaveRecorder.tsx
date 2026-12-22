import { useEffect, useRef, useState } from "react";
import { client, useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";

export type LiveWavePair = { input: File; output: File };
type WaveResult = { input_bytes: number; output_bytes: number };
type Phase = "idle" | "opening" | "recording" | "finishing";
const LIMIT_BYTES = 56 + 10 * 192_000 * 4;

function validWavLength(length: number) {
  return Number.isSafeInteger(length) && length > 56 && length <= LIMIT_BYTES;
}

export default function LiveWaveRecorder({
  onUse,
  onDelete,
  canUse,
}: {
  onUse: (pair: LiveWavePair) => void;
  onDelete: (pair: LiveWavePair) => void;
  canUse: boolean;
}) {
  const t = debugText(useStore((store) => store.lang));
  const connected = useStore((store) => store.connected);
  const running = useStore((store) => store.status?.state === "running");
  const passthrough = useStore((store) => store.settings?.global.passthrough);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [pair, setPair] = useState<LiveWavePair | null>(null);
  const [error, setError] = useState("");
  const session = useRef<{ socket: WebSocket; close: () => void } | null>(null);
  useEffect(() => () => session.current?.close(), []);

  const start = () => {
    if (!running || !connected || passthrough || session.current) return;
    setError("");
    setElapsed(0);
    let socket: WebSocket;
    try {
      socket = client.openLiveWaveCapture();
    } catch {
      setError(t.liveWavesFailed);
      return;
    }
    const listeners = new AbortController();
    let result: WaveResult | undefined;
    let input: File | undefined;
    const close = () => {
      listeners.abort();
      clearTimeout(timer);
      socket.close();
      session.current = null;
    };
    const fail = (message: string) => {
      close();
      setPhase("idle");
      setError(message);
    };
    const timer = setTimeout(() => fail(t.liveWavesFailed), 22_000);
    session.current = { socket, close };
    setPhase("opening");
    const events = { signal: listeners.signal };
    socket.addEventListener("close", () => fail(t.liveWavesFailed), events);
    socket.addEventListener("error", () => fail(t.liveWavesFailed), events);
    socket.addEventListener(
      "message",
      ({ data }) => {
        try {
          if (data instanceof Blob) {
            if (!result || data.size !== (input ? result.output_bytes : result.input_bytes)) {
              fail(t.liveWavesFailed);
              return;
            }
            if (!input) {
              input = new File([data], "rvc-live-input.wav", { type: "audio/wav" });
              return;
            }
            const output = new File([data], "rvc-live-output.wav", { type: "audio/wav" });
            close();
            if (pair) onDelete(pair);
            setPair({ input, output });
            setPhase("idle");
            return;
          }
          const message = JSON.parse(String(data));
          if (message.type === "started" && message.schema_version === 1) {
            setPhase("recording");
          } else if (message.type === "progress" && Number.isFinite(message.elapsed_ms)) {
            setElapsed(message.elapsed_ms / 1000);
          } else if (
            message.type === "result" &&
            message.schema_version === 1 &&
            validWavLength(message.input_bytes) &&
            validWavLength(message.output_bytes)
          ) {
            result = message;
            setElapsed(message.elapsed_ms / 1000);
            setPhase("finishing");
          } else {
            fail(message.code === "stream_changed" ? t.liveWavesChanged : t.liveWavesFailed);
          }
        } catch {
          fail(t.liveWavesFailed);
        }
      },
      events,
    );
  };

  return (
    <details>
      <summary>{t.liveWavesTitle}</summary>
      <p className="muted">{t.liveWavesGuide}</p>
      <div className="row">
        <button
          data-testid="live-waves-start"
          disabled={phase !== "idle" || !running || !connected || passthrough}
          onClick={start}
        >
          {t.liveWavesStart}
        </button>
        {phase !== "idle" && (
          <button
            data-testid="live-waves-stop"
            disabled={phase === "finishing"}
            onClick={() => {
              const current = session.current;
              if (!current) return;
              if (phase === "opening") {
                current.close();
                setPhase("idle");
              } else if (current.socket.readyState === WebSocket.OPEN) {
                current.socket.send("stop");
                setPhase("finishing");
              }
            }}
          >
            {phase === "opening" ? t.replayCancel : t.recordStop}
          </button>
        )}
      </div>
      {phase === "recording" && <p role="status">{elapsed.toFixed(1)} / 10 s</p>}
      {phase === "finishing" && <p role="status">{t.liveWavesFinishing}</p>}
      {phase === "idle" && pair && (
        <div className="row" data-testid="live-waves-ready">
          <button disabled={!canUse} onClick={() => onUse(pair)}>
            {t.liveWavesCompare}
          </button>
          <button onClick={() => saveBlob(pair.input, pair.input.name)}>{t.liveWavesSaveInput}</button>
          <button onClick={() => saveBlob(pair.output, pair.output.name)}>{t.liveWavesSaveOutput}</button>
          <button
            onClick={() => {
              onDelete(pair);
              setPair(null);
            }}
          >
            {t.recordDelete}
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
