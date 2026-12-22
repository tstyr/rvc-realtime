import { useEffect, useRef, useState } from "react";
import type { DebugPitchSnapshot, DebugSample } from "../../api/debug";
import { useStore } from "../../store";
import { debugText } from "./strings";

type Scale = "hz" | "log" | "note";

function note(hz: number): string {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const name = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((midi % 12) + 12) % 12];
  return `${name}${Math.floor(midi / 12) - 1}`;
}

function deltaCents(raw: number, conditioned: number): number | null {
  return raw > 0 && conditioned > 0 ? 1200 * Math.log2(conditioned / raw) : null;
}

function draw(canvas: HTMLCanvasElement, pitch: DebugPitchSnapshot, cursor: number, scale: Scale) {
  const width = Math.round(canvas.clientWidth);
  const height = Math.round(canvas.clientHeight);
  if (width < 110 || height < 60) return;
  const ratio = Math.min(2, window.devicePixelRatio);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  const css = getComputedStyle(canvas);
  const foreground = css.getPropertyValue("--app-foreground").trim();
  const outline = css.getPropertyValue("--app-outline").trim();
  const accent = css.getPropertyValue("--app-ok").trim();
  const left = 59;
  const top = 12;
  const plotWidth = width - left - 14;
  const plotHeight = height - top - 25;
  const start = Math.min(pitch.rmvpe_first_sample, pitch.conditioning_first_sample);
  const end =
    Math.max(pitch.rmvpe_first_sample, pitch.conditioning_first_sample) +
    pitch.frames.length * pitch.hop_samples;
  const x = (sample: number) => left + ((sample - start) / (end - start)) * plotWidth;
  const transform = (hz: number) => (scale === "hz" ? hz : Math.log2(hz));
  const hzValues = pitch.frames.flatMap(([raw, shifted]) => [raw, shifted]).filter((hz) => hz > 0);
  const high = Math.max(100, ...hzValues) * 1.08;
  const low = scale === "hz" ? 0 : Math.min(50, ...hzValues) * 0.92;
  const min = transform(low);
  const max = transform(high);
  const y = (hz: number) => top + ((max - transform(hz)) / (max - min)) * plotHeight;
  const emitted = Math.max(left, Math.min(x(pitch.synth_tail_first_sample), left + plotWidth));
  ctx.fillStyle = css.getPropertyValue("--app-muted").trim();
  ctx.fillRect(emitted, top, left + plotWidth - emitted, plotHeight);
  ctx.font = "11px system-ui";
  ctx.fillStyle = foreground;
  ctx.strokeStyle = outline;
  for (let i = 0; i <= 4; i++) {
    const position = top + (i / 4) * plotHeight;
    const value = max - (i / 4) * (max - min);
    const hz = scale === "hz" ? value : 2 ** value;
    ctx.beginPath();
    ctx.moveTo(left, position);
    ctx.lineTo(left + plotWidth, position);
    ctx.stroke();
    ctx.fillText(scale === "note" ? note(hz) : `${Math.round(hz)} Hz`, 2, position + 4);
  }
  ctx.fillText(`${(start / pitch.sample_rate).toFixed(2)} s`, left, height - 5);
  ctx.textAlign = "right";
  ctx.fillText(`${(end / pitch.sample_rate).toFixed(2)} s`, width - 14, height - 5);

  for (const [index, first] of [pitch.rmvpe_first_sample, pitch.conditioning_first_sample].entries()) {
    ctx.strokeStyle = index === 0 ? foreground : accent;
    ctx.setLineDash(index === 0 ? [] : [5, 3]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let previous = false;
    pitch.frames.forEach((frame, i) => {
      const hz = index === 0 ? frame[0] : frame[1];
      if (hz === 0) {
        previous = false;
        return;
      }
      const sample = first + i * pitch.hop_samples;
      if (previous) ctx.lineTo(x(sample), y(hz));
      else ctx.moveTo(x(sample), y(hz));
      previous = true;
    });
    ctx.stroke();
  }
  const marker = x(pitch.rmvpe_first_sample + cursor * pitch.hop_samples);
  ctx.setLineDash([2, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = foreground;
  ctx.beginPath();
  ctx.moveTo(marker, top);
  ctx.lineTo(marker, top + plotHeight);
  ctx.stroke();
}

function Plot({
  pitch,
  cursor,
  scale,
  label,
}: {
  pitch: DebugPitchSnapshot;
  cursor: number;
  scale: Scale;
  label: string;
}) {
  const theme = useStore((s) => s.theme);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !theme) return;
    const repaint = () => draw(canvas, pitch, cursor, scale);
    repaint();
    const resize = new ResizeObserver(repaint);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [cursor, pitch, scale, theme]);
  return <canvas className="debug-plot" ref={ref} role="img" aria-label={label} />;
}

export function PitchComparison({ samples, shift }: { samples: DebugSample[]; shift: number | undefined }) {
  const t = debugText(useStore((s) => s.lang));
  const [scale, setScale] = useState<Scale>("hz");
  const [chunk, setChunk] = useState<number | null>(null);
  const [frame, setFrame] = useState<number | null>(null);
  const windows = samples.flatMap(({ snapshot }) =>
    snapshot.channel === "pitch" && snapshot.pitch ? [snapshot.pitch] : [],
  );
  const selectedWindow = windows.findIndex((window) => window.chunk === chunk);
  const pitch = windows[selectedWindow] ?? windows.at(-1);
  if (!pitch) return null;
  const cursor = Math.min(frame ?? pitch.frames.length - 1, pitch.frames.length - 1);
  const current = pitch.frames[cursor];
  const deltas = pitch.frames
    .flatMap(([raw, conditioned]) => {
      const delta = deltaCents(raw, conditioned);
      return delta === null ? [] : [delta];
    })
    .sort((a, b) => a - b);
  const upper = deltas[Math.floor(deltas.length / 2)];
  const lower = deltas[Math.floor((deltas.length - 1) / 2)];
  const median = upper === undefined || lower === undefined ? undefined : (upper + lower) / 2;
  const errors =
    shift === undefined ? [] : deltas.map((delta) => Math.abs(delta - shift * 100)).sort((a, b) => a - b);
  const p95 = errors[Math.ceil(errors.length * 0.95) - 1];
  const voicingMatches = pitch.frames.filter(([raw, conditioned]) => raw > 0 === conditioned > 0);
  const describe = (hz: number | undefined) =>
    hz === undefined
      ? t.none
      : hz === 0
        ? t.unvoiced
        : `${hz.toFixed(1)} Hz${scale === "note" ? ` · ${note(hz)}` : ""}`;
  return (
    <section className="stack" data-testid="debug-pitch-comparison">
      <div className="row between">
        <h3>{t.pitchWindow}</h3>
        <label>
          {t.pitchScale}{" "}
          <select value={scale} onChange={(e) => setScale(e.target.value as Scale)}>
            <option value="hz">{t.linearFrequency}</option>
            <option value="log">{t.logFrequency}</option>
            <option value="note">{t.noteNames}</option>
          </select>
        </label>
      </div>
      <Plot pitch={pitch} cursor={cursor} scale={scale} label={t.pitchWindow} />
      <ul className="debug-legend">
        <li>
          <span style={{ borderTopColor: "var(--app-foreground)", borderTopStyle: "solid" }} />
          {t.rmvpeRaw} · {describe(current?.[0])}
        </li>
        <li>
          <span style={{ borderTopColor: "var(--app-ok)", borderTopStyle: "dashed" }} />
          {t.synthesisPitch} · {describe(current?.[1])}
        </li>
      </ul>
      <label>
        {t.pitchWindow} {pitch.chunk}{" "}
        <input
          type="range"
          min={0}
          max={windows.length - 1}
          value={selectedWindow < 0 ? windows.length - 1 : selectedWindow}
          onChange={(e) => {
            const index = Number(e.target.value);
            setChunk(index === windows.length - 1 ? null : (windows[index]?.chunk ?? null));
            setFrame(null);
          }}
        />
      </label>
      <label>
        {t.cursor} {((pitch.rmvpe_first_sample + cursor * pitch.hop_samples) / pitch.sample_rate).toFixed(3)}{" "}
        s{" "}
        <input
          type="range"
          min={0}
          max={pitch.frames.length - 1}
          value={cursor}
          onChange={(e) => setFrame(Number(e.target.value))}
        />
      </label>
      <dl className="debug-values">
        <div>
          <dt>{t.medianShift}</dt>
          <dd>{median === undefined ? t.none : `${(median / 100).toFixed(2)} st`}</dd>
        </div>
        <div>
          <dt>{t.shiftErrorP95}</dt>
          <dd>{p95 === undefined ? t.none : `${p95.toFixed(2)} cents`}</dd>
        </div>
        <div>
          <dt>{t.voicedPairs}</dt>
          <dd>
            {deltas.length} / {pitch.frames.length}
          </dd>
        </div>
        <div>
          <dt>{t.voicingAgreement}</dt>
          <dd>{((100 * voicingMatches.length) / pitch.frames.length).toFixed(1)}%</dd>
        </div>
        <div>
          <dt>{t.coarsePitch}</dt>
          <dd>{current?.[2] ?? t.none}</dd>
        </div>
      </dl>
      <p className="muted">{t.pitchCoordinates}</p>
    </section>
  );
}
