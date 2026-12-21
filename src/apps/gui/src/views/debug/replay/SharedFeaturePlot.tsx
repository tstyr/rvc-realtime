import { useEffect, useMemo, useRef } from "react";
import type { ReplayFeatureFrame } from "../../../api/debug";
import { useStore } from "../../../store";
import { debugText } from "../strings";
import { projectDistributions, projectShared } from "./featurePca";
import { quantile } from "./adaptiveMetrics";

export default function SharedFeaturePlot({
  frames,
  reference,
  stage,
  independent = false,
  showDistances = true,
}: {
  frames: ReplayFeatureFrame[];
  reference: ReplayFeatureFrame[];
  stage: "input" | "mixed" | "protected";
  independent?: boolean;
  showDistances?: boolean;
}) {
  const t = debugText(useStore((store) => store.lang));
  const canvas = useRef<HTMLCanvasElement>(null);
  const projections = useMemo(() => {
    if (independent) {
      const vectors = (series: ReplayFeatureFrame[]) =>
        series.flatMap((frame) => {
          const values = frame[stage];
          return values ? [values] : [];
        });
      return projectDistributions(vectors(frames), vectors(reference));
    }
    const key = ({ sample, source_sample }: ReplayFeatureFrame) => `${sample}/${source_sample}`;
    const byTime = new Map(reference.map((frame) => [key(frame), frame]));
    const first: number[][] = [];
    const second: number[][] = [];
    for (const frame of frames) {
      const pair = byTime.get(key(frame));
      if (frame[stage] && pair?.[stage]) {
        first.push(frame[stage]!);
        second.push(pair[stage]!);
      }
    }
    return projectShared(first, second);
  }, [frames, reference, stage, independent]);
  const distance = (series: ReplayFeatureFrame[]) => {
    const values = series
      .filter((frame) => frame.hits.length)
      .map((frame) => Math.min(...frame.hits.map((hit) => hit[1])));
    const median = quantile(values, 0.5);
    const p90 = quantile(values, 0.9);
    return median == null || p90 == null
      ? t.none
      : `${median.toFixed(3)} / ${p90.toFixed(3)} (n=${values.length})`;
  };
  useEffect(() => {
    const draw = () => {
      if (!canvas.current || !projections) return;
      const element = canvas.current;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      element.width = width;
      element.height = height;
      const ctx = element.getContext("2d");
      if (!ctx) return;
      const all = [...projections.first, ...projections.second];
      const xrange = Math.max(1e-9, ...all.map(([x]) => Math.abs(x)));
      const yrange = Math.max(1e-9, ...all.map(([, y]) => Math.abs(y)));
      ctx.strokeStyle = getComputedStyle(element).getPropertyValue("--app-outline").trim();
      ctx.beginPath();
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width / 2, height);
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();
      const plot = (points: (readonly [number, number])[], color: string, squares: boolean) => {
        ctx.fillStyle = color;
        for (const [a, b] of points) {
          const x = width / 2 + (a / xrange) * (width / 2 - 8);
          const y = height / 2 - (b / yrange) * (height / 2 - 8);
          if (squares) ctx.fillRect(x - 2, y - 2, 4, 4);
          else {
            ctx.beginPath();
            ctx.arc(x, y, 3, 0, 2 * Math.PI);
            ctx.fill();
          }
        }
      };
      plot(projections.first, "#337dc4", false);
      plot(projections.second, "#ce7437", true);
    };
    const element = canvas.current;
    if (!element) return;
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(element);
    return () => resize.disconnect();
  }, [projections]);
  return (
    <section className="stack">
      {projections ? (
        <>
          <canvas
            ref={canvas}
            className="debug-plot debug-index-plot"
            aria-label={independent ? t.replayPairShared : t.sharedFeatures}
            data-testid="feature-shared-pca"
          />
          <p>
            ● {t.sharedCurrent} · ■ {t.featureOtherTake} · PC1 / PC2 · n = {projections.first.length}
          </p>
        </>
      ) : (
        <p>{t.none}</p>
      )}
      {showDistances && (
        <p className="muted">
          {t.sharedDistance} · {t.sharedCurrent} {distance(frames)} · {t.featureOtherTake}{" "}
          {distance(reference)}
        </p>
      )}
    </section>
  );
}
