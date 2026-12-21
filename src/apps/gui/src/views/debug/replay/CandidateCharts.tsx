import { useEffect, useRef } from "react";
import type { TrialMetrics } from "./adaptiveMetrics";

export default function CandidateCharts({
  trials,
  labels,
}: {
  trials: TrialMetrics[];
  labels: [string, string, string];
}) {
  const refs = useRef<(HTMLCanvasElement | null)[]>([]);
  useEffect(() => {
    const draw = () => {
      const values = [...trials].sort((a, b) => a.shift - b.shift);
      const series = [
        [
          (row: TrialMetrics) => row.calibration.distance,
          (row: TrialMetrics) => row.holdout?.distance ?? null,
        ],
        [(row: TrialMetrics) => row.calibration.p95, (row: TrialMetrics) => row.holdout?.p95 ?? null],
        [(row: TrialMetrics) => row.rtf, (row: TrialMetrics) => row.holdout_rtf ?? null],
      ];
      series.forEach((metric, i) => {
        const canvas = refs.current[i];
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx || !canvas.clientWidth) return;
        const width = (canvas.width = canvas.clientWidth);
        const height = (canvas.height = canvas.clientHeight);
        const max = Math.max(1e-6, ...metric.flatMap((read) => values.map((row) => read(row) ?? 0)));
        const foreground = getComputedStyle(canvas).getPropertyValue("--app-foreground").trim();
        const x = (shift: number) => 43 + ((shift + 3) / 6) * (width - 52);
        const y = (value: number) => height - 22 - (value / max) * (height - 38);
        ctx.fillStyle = foreground;
        ctx.fillText(max.toPrecision(3), 3, 18);
        ctx.fillText("0", 18, y(0));
        for (const mark of [-3, -2, -1, 0, 1, 2, 3]) ctx.fillText(String(mark), x(mark) - 3, height - 5);
        ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--app-outline").trim();
        ctx.beginPath();
        ctx.moveTo(x(-3), y(max));
        ctx.lineTo(x(-3), y(0));
        ctx.lineTo(x(3), y(0));
        ctx.stroke();
        metric.forEach((read, group) => {
          const color = group ? "#cb732f" : "#377dc0";
          let previous: [number, number] | null = null;
          ctx.fillStyle = ctx.strokeStyle = color;
          for (const row of values) {
            const value = read(row);
            if (value === null) {
              previous = null;
              continue;
            }
            const current: [number, number] = [x(row.shift), y(value)];
            if (previous) {
              ctx.beginPath();
              ctx.moveTo(...previous);
              ctx.lineTo(...current);
              ctx.stroke();
            }
            ctx.fillRect(current[0] - 2, current[1] - 2, 4, 4);
            previous = current;
          }
        });
      });
    };
    draw();
    const observer = new ResizeObserver(draw);
    for (const canvas of refs.current) if (canvas) observer.observe(canvas);
    return () => observer.disconnect();
  }, [trials]);
  return (
    <div className="stack">
      {labels.map((label, i) => (
        <label key={label}>
          {label}
          <canvas
            className="debug-plot"
            ref={(node) => {
              refs.current[i] = node;
            }}
            aria-label={label}
          />
        </label>
      ))}
    </div>
  );
}
