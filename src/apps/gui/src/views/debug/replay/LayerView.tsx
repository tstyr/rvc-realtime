import { useEffect, useRef, useState } from "react";
import type { ReplayLayer } from "../../../api/debug";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";

export default function LayerView({
  layer,
  reference,
  onBack,
}: {
  layer: ReplayLayer;
  reference: ReplayLayer | null;
  onBack: () => void;
}) {
  const t = debugText(useStore((store) => store.lang));
  const tensor = useRef<HTMLCanvasElement>(null);
  const histogram = useRef<HTMLCanvasElement>(null);
  const [difference, setDifference] = useState(false);
  const aligned =
    reference &&
    reference.first_sample === layer.first_sample &&
    reference.hop_samples === layer.hop_samples &&
    reference.shape.every((size, i) => size === layer.shape[i]) &&
    reference.sampled_shape.every((size, i) => size === layer.sampled_shape[i])
      ? reference
      : null;
  useEffect(() => {
    const pixels = tensor.current?.getContext("2d");
    const bars = histogram.current?.getContext("2d");
    if (!pixels || !bars) return;
    const [width, height] = layer.sampled_shape;
    const image = pixels.createImageData(width, height);
    const other = difference ? aligned : null;
    const range =
      Math.max(1e-6, Math.abs(layer.minimum ?? 0), Math.abs(layer.maximum ?? 0)) * (other ? 2 : 1);
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const i = x * height + y;
        const value = layer.values[i];
        const baseline = other ? other.values[i] : 0;
        const position = 4 * (y * width + x);
        const delta = value == null || baseline == null ? null : value - baseline;
        const amount = delta === null ? 0 : Math.min(1, Math.abs(delta) / range);
        image.data[position] = delta === null ? 130 : 245 - (delta < 0 ? 215 : 30) * amount;
        image.data[position + 1] = delta === null ? 130 : 245 - 190 * amount;
        image.data[position + 2] = delta === null ? 130 : 245 - (delta > 0 ? 220 : 25) * amount;
        image.data[position + 3] = 255;
      }
    }
    pixels.putImageData(image, 0, 0);
    const binWidth = bars.canvas.width / layer.histogram.length;
    const maximum = Math.max(1, ...layer.histogram);
    bars.clearRect(0, 0, bars.canvas.width, bars.canvas.height);
    bars.fillStyle = "#427abe";
    layer.histogram.forEach((count, bin) => {
      const size = (count / maximum) * (bars.canvas.height - 4);
      bars.fillRect(binWidth * bin, bars.canvas.height - size, Math.max(1, binWidth - 2), size);
    });
  }, [aligned, difference, layer]);
  const name =
    layer.layer < 12
      ? `HuBERT ${layer.layer + 1}`
      : ["RMVPE log-mel", "RMVPE salience", "Synth encoder", "Synth flow", "Synth generator pre"][
          layer.layer - 12
        ];
  const number = (value: number | null) => (value === null ? t.none : value.toPrecision(5));
  return (
    <section className="stack">
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          onClick={() =>
            saveBlob(
              new Blob([JSON.stringify({ schema_version: 1, ...layer }, null, 2)], {
                type: "application/json",
              }),
              "rvc-layer-snapshot.json",
            )
          }
        >
          {t.saveJson}
        </button>
      </div>
      <h3>{name}</h3>
      <p>
        {layer.dtype} · {layer.shape.join(" × ")} · {t.layerChunk} {layer.chunk}
      </p>
      <p className="muted">
        {t.layerTime} {(layer.first_sample / 16000).toFixed(3)}–
        {((layer.first_sample + (layer.shape[0] - 1) * layer.hop_samples) / 16000).toFixed(3)} s{" · "}
        {(layer.hop_samples / 16).toFixed(0)} ms · {t.layerCaptureTime} {layer.capture_ms.toFixed(3)} ms
      </p>
      <div className="row">
        <span>
          {t.layerRange} {number(layer.minimum)} – {number(layer.maximum)}
        </span>
        <span>
          {t.layerAverage} {number(layer.mean)}
        </span>
        <span>σ {number(layer.stddev)}</span>
        <span>L2 {number(layer.norm)}</span>
        <span>
          {t.layerFinite} {layer.finite} · NaN {layer.nan} · Inf {layer.infinite}
        </span>
      </div>
      {aligned ? (
        <label>
          <input
            type="checkbox"
            checked={difference}
            onChange={(event) => setDifference(event.target.checked)}
          />{" "}
          {t.layerDifference}
        </label>
      ) : null}
      <canvas
        ref={tensor}
        className="debug-plot debug-layer-pixels"
        width={layer.sampled_shape[0]}
        height={layer.sampled_shape[1]}
        aria-label={t.layerHeatmap}
        data-testid="layer-heatmap"
      />
      <p className="muted">
        {t.layerHeatmap} · {layer.sampled_shape.join(" × ")}
      </p>
      <canvas ref={histogram} className="debug-plot" width={600} height={128} aria-label={t.layerHistogram} />
      <p className="muted">
        {t.layerHistogram} · {number(layer.minimum)} – {number(layer.maximum)}
      </p>
    </section>
  );
}
