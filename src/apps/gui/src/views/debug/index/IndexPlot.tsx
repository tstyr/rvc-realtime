import { useEffect, useRef } from "react";
import { useStore } from "../../../store";

export type Vec3 = [number, number, number];
export type Point = [row: number, id: number, list: number, size: number, position: Vec3, centroid: Vec3];

type Overlay = { position: Vec3; color: string; shape: "square" | "cross" | "circle" };

export function IndexPlot({
  points,
  selected,
  overlay,
  yaw,
  tilt,
  zoom,
  label,
  select,
}: {
  points: Point[];
  selected: number;
  overlay: Overlay[];
  yaw: number;
  tilt: number;
  zoom: number;
  label: string;
  select: (index: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const marks = useRef<{ x: number; y: number; z: number; index: number }[]>([]);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !theme) return;
    const draw = () => {
      const width = c.clientWidth;
      const height = c.clientHeight;
      if (!width || !height) return;
      const density = Math.min(2, devicePixelRatio);
      c.width = Math.round(width * density);
      c.height = Math.round(height * density);
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.scale(density, density);
      const cos = Math.cos(yaw),
        sin = Math.sin(yaw);
      const up = Math.cos(tilt),
        forward = Math.sin(tilt);
      let radius = 0;
      for (const p of points) radius = Math.max(radius, Math.hypot(...p[4]));
      const scale = (Math.min(width, height) * 0.43 * zoom) / (radius || 1);
      const project = ([a, b, c3]: Vec3) => {
        const z = a * sin + c3 * cos;
        return {
          x: width / 2 + (a * cos - c3 * sin) * scale,
          y: height / 2 - (b * up - z * forward) * scale,
          z: b * forward + z * up,
        };
      };
      marks.current = points.map((p, index) => ({ ...project(p[4]), index })).sort((a, b) => a.z - b.z);
      ctx.globalAlpha = 0.52;
      for (const { x, y, index } of marks.current) {
        ctx.fillStyle = `hsl(${((points[index]?.[2] ?? 0) * 137.5) % 360} 72% 48%)`;
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
      ctx.globalAlpha = 1;
      const current = points[selected];
      const layer: Overlay[] = current
        ? [
            { position: current[4], color: "--app-foreground", shape: "square" },
            { position: current[5], color: "--app-warn", shape: "cross" },
            ...overlay,
          ]
        : overlay;
      const css = getComputedStyle(c);
      for (const marker of layer) {
        const { x, y } = project(marker.position);
        ctx.strokeStyle = css.getPropertyValue(marker.color).trim();
        ctx.lineWidth = 2;
        ctx.beginPath();
        if (marker.shape === "circle") ctx.arc(x, y, 5, 0, 2 * Math.PI);
        else if (marker.shape === "square") ctx.rect(x - 5, y - 5, 10, 10);
        else {
          ctx.moveTo(x - 5, y);
          ctx.lineTo(x + 5, y);
          ctx.moveTo(x, y - 5);
          ctx.lineTo(x, y + 5);
        }
        ctx.stroke();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(c);
    return () => observer.disconnect();
  }, [points, selected, overlay, yaw, tilt, zoom, theme]);
  return (
    <canvas
      className="debug-plot debug-index-plot"
      ref={canvas}
      aria-label={label}
      role="img"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        let best = 12;
        let index = -1;
        for (const mark of marks.current) {
          const distance = Math.hypot(mark.x - x, mark.y - y);
          if (distance <= best) {
            best = distance;
            index = mark.index;
          }
        }
        if (index >= 0) select(index);
      }}
    />
  );
}
