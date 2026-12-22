import { useEffect, useRef, useState } from "react";
import { browserAudioSupport, openLocalMic } from "../../../audio/browserAudio";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";

export function recordedWave(blocks: Float32Array[], count: number, rate: number) {
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646);
  header.setUint32(4, 36 + 2 * count, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, 2 * rate, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, 2 * count, true);
  const pcm = new DataView(new ArrayBuffer(2 * count));
  let index = 0;
  for (const chunk of blocks)
    for (const sample of chunk)
      pcm.setInt16(2 * index++, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  return new File([header.buffer, pcm.buffer], "rvc-local-input.wav", { type: "audio/wav" });
}

export default function RecordInput({
  disabled,
  onRecord,
  recording,
  onDelete,
  onActive,
}: {
  disabled: boolean;
  onRecord: (file: File) => void;
  recording: File | null;
  onDelete: () => void;
  onActive: (active: boolean) => void;
}) {
  const t = debugText(useStore((store) => store.lang));
  const [phase, setPhase] = useState<"idle" | "opening" | "recording">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState(false);
  const recordingJob = useRef<{ controller: AbortController; stop: () => void } | null>(null);
  useEffect(() => () => recordingJob.current?.controller.abort(), []);
  const start = async () => {
    if (recordingJob.current) return;
    const controller = new AbortController();
    let count = 0;
    let rate = 0;
    const blocks: Float32Array[] = [];
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      if (recordingJob.current?.controller !== controller) return;
      recordingJob.current = null;
      controller.abort();
      setPhase("idle");
      onActive(false);
      if (rate > 0 && count >= rate * 0.05) onRecord(recordedWave(blocks, count, rate));
    };
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    recordingJob.current = { controller, stop };
    setSeconds(0);
    setError(false);
    setPhase("opening");
    onActive(true);
    try {
      await openLocalMic(
        controller.signal,
        (pcm, sampleRate) => {
          rate = sampleRate;
          const next = pcm.subarray(0, Math.min(pcm.length, 30 * rate - count));
          count += next.length;
          blocks.push(next);
          setSeconds(Math.floor(count / rate));
          if (count >= 30 * rate) stop();
        },
        stop,
      );
      if (!controller.signal.aborted) {
        setPhase("recording");
        timer = setTimeout(stop, 30_000);
      }
    } catch {
      if (!controller.signal.aborted) {
        stop();
        setError(true);
      }
    }
  };
  return (
    <div className="stack">
      <div className="row">
        {phase === "idle" ? (
          <button
            disabled={disabled || !browserAudioSupport().audio}
            onClick={() => void start()}
            data-testid="replay-record"
          >
            {t.recordInput}
          </button>
        ) : (
          <button onClick={() => recordingJob.current?.stop()} data-testid="replay-record-stop">
            {t.recordStop} · {seconds}s
          </button>
        )}
        {recording && phase === "idle" ? (
          <button onClick={onDelete} disabled={disabled}>
            {t.recordDelete}
          </button>
        ) : null}
        {recording && phase === "idle" ? (
          <button onClick={() => saveBlob(recording, recording.name)} disabled={disabled}>
            {t.recordSave}
          </button>
        ) : null}
      </div>
      <p className="muted">{t.recordStorage}</p>
      {recording ? (
        <p role="status" data-testid="replay-recording-ready">
          {t.recordReady} · {(recording.size / 1024).toFixed(0)} KiB
        </p>
      ) : null}
      {error ? <p role="alert">{t.recordFailed}</p> : null}
    </div>
  );
}
