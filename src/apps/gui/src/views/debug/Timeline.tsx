import { useEffect, useRef, useState } from "react";
import type { DebugSample } from "../../api/debug";
import { useStore } from "../../store";
import { debugText } from "./strings";

interface Series {
  label: string;
  value: (sample: DebugSample) => number | null;
  color: string;
  dash: number[];
}

function plot(
  canvas: HTMLCanvasElement,
  points: DebugSample[],
  series: Series[],
  selected: DebugSample | undefined,
) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(2, window.devicePixelRatio);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  const css = getComputedStyle(canvas);
  const left = 54;
  const right = width - 16;
  const top = 12;
  const bottom = height - 22;
  const first = points[0]?.elapsed_ms;
  const end = points.at(-1)?.elapsed_ms;
  if (first === undefined || end === undefined) return;
  const x = (elapsed: number) => left + ((elapsed - first) / Math.max(1, end - first)) * (right - left);
  let peak = 1;
  for (const line of series) {
    for (const point of points) peak = Math.max(peak, line.value(point) ?? 0);
  }
  const axisMax = Math.ceil(peak / 10) * 10;
  const y = (ms: number) => bottom - (ms / axisMax) * (bottom - top);
  ctx.font = "12px system-ui";
  ctx.fillStyle = css.getPropertyValue("--app-foreground").trim();
  ctx.strokeStyle = css.getPropertyValue("--app-outline").trim();
  for (let i = 0; i <= 4; i++) {
    const mark = (i * axisMax) / 4;
    const vertical = y(mark);
    ctx.beginPath();
    ctx.moveTo(left, vertical);
    ctx.lineTo(right, vertical);
    ctx.stroke();
    ctx.fillText(`${mark} ms`, 1, vertical + 4);
  }
  ctx.fillText(`${(first / 1000).toFixed(1)} s`, left, height - 5);
  if (right - left > 60) {
    ctx.textAlign = "right";
    ctx.fillText(`${(end / 1000).toFixed(1)} s`, right, height - 5);
  }
  for (const line of series) {
    ctx.strokeStyle = css.getPropertyValue(line.color).trim();
    ctx.lineWidth = 1.75;
    ctx.setLineDash(line.dash);
    ctx.beginPath();
    let previous = false;
    for (const point of points) {
      const value = line.value(point);
      if (value === null) {
        previous = false;
        continue;
      }
      if (previous) ctx.lineTo(x(point.elapsed_ms), y(value));
      else ctx.moveTo(x(point.elapsed_ms), y(value));
      previous = true;
    }
    ctx.stroke();
  }
  if (selected) {
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = css.getPropertyValue("--app-foreground").trim();
    ctx.lineWidth = 1;
    ctx.beginPath();
    const cursor = x(selected.elapsed_ms);
    ctx.moveTo(cursor, top);
    ctx.lineTo(cursor, bottom);
    ctx.stroke();
  }
}

function TimelinePlot({
  points,
  series,
  selected,
  label,
}: {
  points: DebugSample[];
  series: Series[];
  selected: DebugSample;
  label: string;
}) {
  const theme = useStore((s) => s.theme);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element || !theme) return;
    const repaint = () => plot(element, points, series, selected);
    repaint();
    const observer = new ResizeObserver(repaint);
    observer.observe(element);
    return () => observer.disconnect();
  }, [points, selected, series, theme]);
  return <canvas ref={canvas} className="debug-plot" aria-label={label} role="img" />;
}

export function Timeline({ samples }: { samples: DebugSample[] }) {
  const t = debugText(useStore((s) => s.lang));
  const [range, setRange] = useState(30);
  const [cursor, setCursor] = useState<number | null>(null);
  const latest = samples[samples.length - 1];
  const points = latest
    ? samples.filter((sample) => latest.elapsed_ms - sample.elapsed_ms <= 1000 * range)
    : [];
  const index = cursor === null ? points.length - 1 : points.findIndex((point) => point.elapsed_ms >= cursor);
  const selected = points[index] ?? latest;
  const series: Series[] =
    latest?.snapshot.channel === "performance"
      ? [
          {
            label: t.processing,
            value: (s) =>
              s.snapshot.channel === "performance" ? (s.snapshot.timings?.last_ms ?? null) : null,
            color: "--app-foreground",
            dash: [],
          },
          {
            label: "P95",
            value: (s) =>
              s.snapshot.channel === "performance" ? (s.snapshot.timings?.p95_ms ?? null) : null,
            color: "--app-ok",
            dash: [6, 3],
          },
        ]
      : [
          {
            label: t.deviceInput,
            value: (s) => (s.snapshot.channel === "buffers" ? s.snapshot.queues.device_input_ms : null),
            color: "--app-foreground",
            dash: [],
          },
          {
            label: t.streamInput,
            value: (s) => (s.snapshot.channel === "buffers" ? s.snapshot.queues.stream_input_ms : null),
            color: "--app-ok",
            dash: [6, 3],
          },
          {
            label: t.deviceOutput,
            value: (s) => (s.snapshot.channel === "buffers" ? s.snapshot.queues.device_output_ms : null),
            color: "--app-warn",
            dash: [2, 3],
          },
        ];
  const visible = series.filter((line) => points.some((point) => line.value(point) !== null));
  if (points.length < 2 || visible.length === 0 || !selected) return null;
  return (
    <section className="stack" data-testid="debug-timeline">
      <div className="row between">
        <h3>{t.timeline}</h3>
        <label>
          {t.range}{" "}
          <select value={range} onChange={(e) => setRange(Number(e.target.value))}>
            {[10, 30, 60, 120].map((seconds) => (
              <option key={seconds} value={seconds}>
                {seconds} s
              </option>
            ))}
          </select>
        </label>
      </div>
      <TimelinePlot points={points} series={visible} selected={selected} label={t.timeline} />
      <label className="row">
        <span>
          {t.cursor} {(selected.elapsed_ms / 1000).toFixed(1)} s
        </span>
        <input
          type="range"
          min={0}
          max={points.length - 1}
          value={Math.max(0, points.indexOf(selected))}
          onChange={(e) => {
            const next = Number(e.target.value);
            setCursor(next === points.length - 1 ? null : (points[next]?.elapsed_ms ?? null));
          }}
        />
      </label>
      <ul className="debug-legend">
        {visible.map((line) => {
          const value = line.value(selected);
          return (
            <li key={line.label}>
              <span
                style={{
                  borderTopColor: `var(${line.color})`,
                  borderTopStyle: line.dash.length ? "dashed" : "solid",
                }}
              />
              {line.label} · {value === null ? t.none : `${value.toFixed(2)} ms`}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
