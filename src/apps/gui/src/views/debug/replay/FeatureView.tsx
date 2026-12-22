import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ReplayFeatureFrame } from "../../../api/debug";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";

type Stage = "input" | "mixed" | "protected";
const SharedFeaturePlot = lazy(() => import("./SharedFeaturePlot"));

function metrics(values: number[], other?: number[]) {
  let sum = 0,
    power = 0,
    diff = 0,
    dot = 0,
    reference = 0;
  values.forEach((x, i) => {
    sum += x;
    power += x * x;
    const y = other?.[i];
    if (y !== undefined) {
      diff += (x - y) ** 2;
      dot += x * y;
      reference += y * y;
    }
  });
  const mean = sum / values.length;
  return {
    mean,
    std: Math.sqrt(Math.max(0, power / values.length - mean * mean)),
    l2: Math.sqrt(power),
    distance: other ? Math.sqrt(diff) : null,
    cosine: other && power > 0 && reference > 0 ? dot / Math.sqrt(power * reference) : null,
  };
}

function Heatmap({
  frames,
  stage,
  label,
  onPick,
}: {
  frames: ReplayFeatureFrame[];
  stage: Stage;
  label: string;
  onPick: (i: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx) return;
    const width = frames.length;
    const height = 768;
    element.width = width;
    element.height = height;
    const image = ctx.createImageData(width, height);
    frames.forEach((frame, x) => {
      for (let d = 0; d < height; d++) {
        const value = frame[stage]?.[d];
        const intensity = value === undefined ? 0 : Math.min(1, Math.abs(value) / 3);
        const p = 4 * (d * width + x);
        image.data[p] = value === undefined ? 115 : 235 - (value < 0 ? 175 : 0) * intensity;
        image.data[p + 1] = value === undefined ? 115 : 235 - 160 * intensity;
        image.data[p + 2] = value === undefined ? 115 : 235 - (value > 0 ? 175 : 0) * intensity;
        image.data[p + 3] = 255;
      }
    });
    ctx.putImageData(image, 0, 0);
  }, [frames, stage]);
  return (
    <canvas
      ref={canvas}
      className="debug-plot"
      role="img"
      aria-label={label}
      onClick={(event) => {
        const area = event.currentTarget.getBoundingClientRect();
        onPick(
          Math.max(
            0,
            Math.min(
              frames.length - 1,
              Math.floor((frames.length * (event.clientX - area.left)) / area.width),
            ),
          ),
        );
      }}
    />
  );
}

function VectorPlot({ data, label }: { data: number[]; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !theme) return;
    const draw = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--app-foreground").trim();
      const max = Math.max(1, ...data.map(Math.abs));
      ctx.beginPath();
      data.forEach((value, i) => {
        const x = 3 + (i * (width - 6)) / Math.max(1, data.length - 1);
        const y = height / 2 - (value * (height / 2 - 7)) / max;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    return () => resize.disconnect();
  }, [data, theme]);
  return <canvas ref={ref} className="debug-plot" role="img" aria-label={label} />;
}

export default function FeatureView({
  frames,
  reference,
  onBack,
}: {
  frames: ReplayFeatureFrame[];
  reference?: ReplayFeatureFrame[];
  onBack: () => void;
}) {
  const t = debugText(useStore((s) => s.lang));
  const [cursor, setCursor] = useState(0);
  const [stage, setStage] = useState<Stage>("input");
  const [showProjection, setShowProjection] = useState(false);
  const current = frames[cursor];
  if (!current) return null;
  const values = current[stage];
  const matched = reference?.find(
    ({ source_sample, sample }) => source_sample === current.source_sample && sample === current.sample,
  );
  const comparison = matched?.[stage] ?? (stage !== "input" ? current.input : frames[cursor - 1]?.input);
  const comparisonLabel = matched?.[stage]
    ? t.featureOtherTake
    : stage === "input"
      ? t.featurePrevious
      : t.featureInput;
  const stats = values ? metrics(values, comparison) : null;
  return (
    <section className="stack">
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          onClick={() =>
            saveBlob(
              new Blob([JSON.stringify({ schema_version: 1, sample_rate: 16000, frames })], {
                type: "application/json",
              }),
              "rvc-replay-features.json",
            )
          }
        >
          {t.featureExport}
        </button>
      </div>
      <p className="muted">{t.featureScale}</p>
      <label>
        {t.featureStage}{" "}
        <select value={stage} onChange={(event) => setStage(event.target.value as Stage)}>
          <option value="input">{t.featureInput}</option>
          <option value="mixed" disabled={!frames.some((frame) => frame.mixed)}>
            {t.featureMixed}
          </option>
          <option value="protected" disabled={!frames.some((frame) => frame.protected)}>
            {t.featureProtected}
          </option>
        </select>
      </label>
      <Heatmap frames={frames} stage={stage} label={t.featureHeatmap} onPick={setCursor} />
      {reference?.length ? (
        <>
          <button onClick={() => setShowProjection(!showProjection)} aria-pressed={showProjection}>
            {t.sharedFeatures}
          </button>
          {showProjection ? (
            <Suspense fallback={<p role="status">{t.loading}</p>}>
              <SharedFeaturePlot frames={frames} reference={reference} stage={stage} />
            </Suspense>
          ) : null}
        </>
      ) : null}
      <label>
        {t.cursor} {(current.sample / 16000).toFixed(3)} s · HuBERT{" "}
        {(current.source_sample / 16000).toFixed(3)} s{" "}
        <input
          type="range"
          min={0}
          max={frames.length - 1}
          value={cursor}
          onChange={(event) => setCursor(Number(event.target.value))}
        />
      </label>
      {values && stats ? (
        <>
          <VectorPlot data={values} label={t.featureVector} />
          <p>
            {t.featureMean} {stats.mean.toFixed(3)} · σ {stats.std.toFixed(3)} · L2 {stats.l2.toFixed(3)}
          </p>
          <p>
            {comparisonLabel} · L2 Δ {stats.distance?.toFixed(3) ?? t.none} · cosine{" "}
            {stats.cosine?.toFixed(3) ?? t.none}
          </p>
        </>
      ) : (
        <p>{t.none}</p>
      )}
      {current.hits.length ? (
        <table data-testid="feature-index-hits">
          <thead>
            <tr>
              <th>ID</th>
              <th>L2²</th>
              <th>{t.indexWeight}</th>
            </tr>
          </thead>
          <tbody>
            {current.hits.map(([id, distance, weight], order) => (
              <tr key={order}>
                <td>{id}</td>
                <td>{distance.toPrecision(6)}</td>
                <td>{weight.toFixed(5)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t.featureNoHits}</p>
      )}
    </section>
  );
}
