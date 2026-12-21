import { useEffect, useRef } from "react";
import { useStore } from "../../../store";
import { pitchNote } from "../pitchNote";

export type PitchScale = "hz" | "log" | "note";

export interface PitchLine {
  label: string;
  values: Float32Array;
  color: string;
  dash: number[];
}

const left = 56;
const right = 14;
const top = 12;
const bottom = 24;

export function AlignedPitchPlot({
  lines,
  first,
  hop,
  duration,
  time,
  scale,
  label,
}: {
  lines: PitchLine[];
  first: number;
  hop: number;
  duration: number;
  time: number;
  scale: PitchScale;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !theme) return;
    const draw = () => {
      const width = Math.round(canvas.clientWidth);
      const height = Math.round(canvas.clientHeight);
      if (width < 110 || height < 70) return;
      const pixels = Math.min(2, window.devicePixelRatio);
      canvas.width = Math.round(width * pixels);
      canvas.height = Math.round(height * pixels);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(pixels, pixels);
      const css = getComputedStyle(canvas);
      const plotWidth = width - left - right;
      const plotHeight = height - top - bottom;
      const x = (ms: number) => left + (ms / duration) * plotWidth;
      const transform = (hz: number) => (scale === "hz" ? hz : Math.log2(hz));
      let minHz = 60;
      let maxHz = 100;
      for (const { values } of lines) {
        for (const hz of values) {
          if (hz > 0) {
            minHz = Math.min(minHz, hz);
            maxHz = Math.max(maxHz, hz);
          }
        }
      }
      const min = transform(scale === "hz" ? 0 : minHz * 0.92);
      const max = transform(maxHz * 1.08);
      const y = (hz: number) => top + plotHeight * ((max - transform(hz)) / (max - min));
      ctx.font = "11px system-ui";
      ctx.fillStyle = css.getPropertyValue("--app-foreground").trim();
      ctx.strokeStyle = css.getPropertyValue("--app-outline").trim();
      for (let tick = 0; tick <= 4; tick++) {
        const level = top + (tick / 4) * plotHeight;
        const value = max - (tick / 4) * (max - min);
        const hz = scale === "hz" ? value : 2 ** value;
        ctx.beginPath();
        ctx.moveTo(left, level);
        ctx.lineTo(width - right, level);
        ctx.stroke();
        ctx.fillText(scale === "note" ? pitchNote(hz) : `${Math.round(hz)} Hz`, 3, level + 4);
      }
      ctx.fillText("0 s", left, height - 5);
      ctx.textAlign = "right";
      ctx.fillText(`${(duration / 1000).toFixed(2)} s`, width - right, height - 5);
      for (const { values, color, dash } of lines) {
        ctx.strokeStyle = css.getPropertyValue(color).trim();
        ctx.setLineDash(dash);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        let previous = false;
        values.forEach((hz, i) => {
          if (!(hz > 0)) {
            previous = false;
            return;
          }
          const position = x(first + i * hop);
          if (previous) ctx.lineTo(position, y(hz));
          else {
            ctx.moveTo(position, y(hz));
            ctx.lineTo(position + 0.1, y(hz));
          }
          previous = true;
        });
        ctx.stroke();
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [duration, first, hop, lines, scale, theme]);
  const ratio = time / duration;
  return (
    <div className="debug-plot-frame">
      <canvas className="debug-plot" role="img" aria-label={label} ref={ref} />
      <span
        aria-hidden="true"
        className="debug-plot-cursor"
        style={{ left: `calc(${ratio * 100}% + ${left - (left + right) * ratio}px)` }}
      />
    </div>
  );
}
