import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import { useStore } from "../../../store";
import { columns, valueAt, type Series } from "./qualityMetrics";

export interface QualityLine {
  label: string;
  /** styles.css の色の変数名。 */
  color: string;
  dash?: number[];
  points: Series;
}

const left = 48;
const right = 10;
const top = 12;
const bottom = 24;

/** 時間を横軸にした小さなグラフ。複数を縦に並べ、時刻のカーソルを共有する。値はカーソルの位置のものを見出しに出す。 */
export default function QualityPlot({
  title,
  lines,
  range,
  duration,
  time,
  onTime,
  format,
  none,
}: {
  title: string;
  lines: QualityLine[];
  /** 縦軸の範囲。省略すると 0 から最大値まで。 */
  range?: [number, number];
  duration: number;
  time: number;
  onTime: (time: number) => void;
  format: (value: number) => string;
  none: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((s) => s.theme);
  const [min, max] = useMemo(() => {
    if (range) return range;
    let high = 0;
    for (const { points } of lines) for (const { value } of points) high = Math.max(high, value ?? 0);
    return [0, high > 0 ? high * 1.08 : 1];
  }, [lines, range]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !theme) return;
    const draw = () => {
      const width = Math.round(canvas.clientWidth);
      const height = Math.round(canvas.clientHeight);
      const ctx = canvas.getContext("2d");
      if (width < 110 || height < 60 || !ctx) return;
      const pixels = Math.min(2, window.devicePixelRatio);
      canvas.width = Math.round(width * pixels);
      canvas.height = Math.round(height * pixels);
      ctx.scale(pixels, pixels);
      const css = getComputedStyle(canvas);
      const plotWidth = width - left - right;
      const y = (value: number) => top + ((max - value) / (max - min)) * (height - top - bottom);
      ctx.font = "11px system-ui";
      ctx.fillStyle = css.getPropertyValue("--app-foreground").trim();
      ctx.strokeStyle = css.getPropertyValue("--app-outline").trim();
      for (const value of [min, (min + max) / 2, max]) {
        const level = Math.round(y(value)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, level);
        ctx.lineTo(width - right, level);
        ctx.stroke();
        ctx.fillText(format(value), 3, level + 4);
      }
      ctx.fillText("0 s", left, height - 6);
      ctx.textAlign = "right";
      ctx.fillText(`${duration.toFixed(2)} s`, width - right, height - 6);
      ctx.lineWidth = 2;
      ctx.lineJoin = ctx.lineCap = "round";
      for (const { points, color, dash } of lines) {
        ctx.strokeStyle = css.getPropertyValue(color).trim();
        ctx.setLineDash(dash ?? []);
        ctx.beginPath();
        // 点の間隔が 1 列より広いときは、間の空いた列をつなぐ
        const gap = Math.ceil((plotWidth * 1.5 * spacing(points)) / duration) + 1;
        let previous = -Infinity;
        columns(points, duration, Math.max(1, Math.round(plotWidth))).forEach((column, i) => {
          if (!column) return;
          const x = left + i + 0.5;
          if (i - previous > gap) ctx.moveTo(x, y(column[0]));
          else ctx.lineTo(x, y(column[0]));
          ctx.lineTo(x + 0.1, y(column[1]));
          previous = i;
        });
        ctx.stroke();
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [lines, min, max, duration, format, theme]);
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - left) / Math.max(1, box.width - left - right);
    onTime(Math.max(0, Math.min(1, ratio)) * duration);
  };
  const ratio = duration > 0 ? time / duration : 0;
  return (
    <figure className="debug-quality">
      <figcaption>
        <strong>{title}</strong>
        <ul className="debug-legend">
          {lines.map(({ label, color, dash, points }) => {
            const value = valueAt(points, time);
            return (
              <li key={label}>
                <span
                  style={{
                    borderTopColor: `var(${color})`,
                    borderTopStyle: dash?.length ? "dashed" : "solid",
                  }}
                />
                {label} {value === null ? none : format(value)}
              </li>
            );
          })}
        </ul>
      </figcaption>
      <div className="debug-plot-frame" onPointerMove={move} onPointerDown={move}>
        <canvas className="debug-plot" role="img" aria-label={title} ref={ref} />
        <span
          aria-hidden="true"
          className="debug-plot-cursor"
          style={{ left: `calc(${ratio * 100}% + ${left - (left + right) * ratio}px)` }}
        />
      </div>
    </figure>
  );
}

function spacing(points: Series) {
  return points.length > 1 ? (points[points.length - 1]!.time - points[0]!.time) / (points.length - 1) : 0;
}
