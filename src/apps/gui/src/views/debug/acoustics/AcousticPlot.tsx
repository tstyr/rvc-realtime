import { useEffect, useRef } from "react";
import { useStore } from "../../../store";
import type { PitchTrack, Spectrogram } from "./analysis";
import type { AcousticResult, AnalysisRange } from "./protocol";

const left = 52;
const margin = 12;
const bottomMargin = 24;

function frequency(ratio: number, nyquist: number, logarithmic: boolean) {
  const low = 50;
  return logarithmic ? low * (nyquist / low) ** ratio : nyquist * ratio;
}

function paintSpectrum(
  ctx: CanvasRenderingContext2D,
  spectrum: Spectrogram,
  width: number,
  height: number,
  duration: number,
  logarithmic: boolean,
) {
  const plotWidth = width - left - margin;
  const plotHeight = height - bottomMargin - margin;
  const image = ctx.createImageData(plotWidth, plotHeight);
  for (let y = 0; y < plotHeight; y++) {
    const ratio = 1 - y / Math.max(1, plotHeight - 1);
    const hz = frequency(ratio, spectrum.rate / 2, logarithmic);
    const bin = Math.min(spectrum.bins - 1, Math.round((hz * spectrum.fft) / spectrum.rate));
    for (let x = 0; x < plotWidth; x++) {
      const sec = (x / Math.max(1, plotWidth - 1)) * duration;
      const frame = Math.round((sec * spectrum.rate - spectrum.window / 2) / spectrum.hop);
      const value =
        frame < 0 || frame >= spectrum.frames ? -90 : (spectrum.dbfs[frame * spectrum.bins + bin] ?? -90);
      const t = Math.max(0, Math.min(1, (value + 90) / 80));
      const pixel = 4 * (x + y * plotWidth);
      image.data[pixel] = 9 + 241 * t ** 2;
      image.data[pixel + 1] = 15 + 189 * t;
      image.data[pixel + 2] = 32 + 155 * t ** 0.5 - 89 * t ** 3;
      image.data[pixel + 3] = 255;
    }
  }
  ctx.putImageData(image, left, margin);
  ctx.textAlign = "right";
  for (const tick of [0, 0.5, 1]) {
    const hz = Math.round(frequency(tick, spectrum.rate / 2, logarithmic));
    const label = hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${hz} Hz`;
    ctx.fillText(label, left - 4, margin + plotHeight * (1 - tick) + 4);
  }
}

function paintPitch(
  ctx: CanvasRenderingContext2D,
  pitch: PitchTrack,
  width: number,
  height: number,
  duration: number,
  fg: string,
  colors: string[],
) {
  const plotWidth = width - left - margin;
  const plotHeight = height - bottomMargin - margin;
  const upperHeight = Math.round(plotHeight * 0.32);
  const line = (
    values: Float32Array,
    stride: number,
    column: number,
    from: number,
    size: number,
    max: number,
    color: string,
  ) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    let previous = false;
    for (let frame = 0; frame < pitch.f0_hz.length; frame++) {
      const hz = values[frame * stride + column] ?? 0;
      if (!hz) {
        previous = false;
        continue;
      }
      const sec = (frame * pitch.hop_ms + pitch.window_ms / 2) / 1000;
      const x = left + (sec / duration) * plotWidth;
      const y = from + size * (1 - Math.min(hz / max, 1));
      if (previous) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      previous = true;
    }
    ctx.stroke();
  };
  ctx.strokeStyle = fg;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(left, margin + upperHeight);
  ctx.lineTo(width - margin, margin + upperHeight);
  ctx.stroke();
  ctx.setLineDash([]);
  line(pitch.f0_hz, 1, 0, margin, upperHeight, pitch.max_f0_hz, fg);
  for (let i = 0; i < 3; i++) {
    line(
      pitch.formants_hz,
      3,
      i,
      margin + upperHeight + 8,
      plotHeight - upperHeight - 8,
      4500,
      colors[i] ?? fg,
    );
  }
  ctx.textAlign = "right";
  ctx.fillText("F0", left - 4, margin + 12);
  ctx.fillText(`${pitch.max_f0_hz} Hz`, left - 4, margin + 26);
  ctx.fillText("F1–F3", left - 4, margin + upperHeight + 14);
  ctx.fillText("4500 Hz", left - 4, margin + upperHeight + 28);
}

export function AcousticPlot({
  result,
  duration,
  time,
  logarithmic,
  label,
  range,
}: {
  result: AcousticResult;
  duration: number;
  time: number;
  logarithmic: boolean;
  label: string;
  range?: AnalysisRange;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((state) => state.theme);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !theme) return;
    const repaint = () => {
      const width = Math.min(1400, Math.round(canvas.clientWidth));
      const height = Math.round(canvas.clientHeight);
      if (width < 100 || height < 80) return;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const css = getComputedStyle(canvas);
      const fg = css.getPropertyValue("--app-foreground").trim();
      ctx.fillStyle = fg;
      ctx.font = "11px system-ui";
      if (result.spectrum) paintSpectrum(ctx, result.spectrum, width, height, duration, logarithmic);
      if (result.pitch) {
        const colors = ["--app-ok", "--app-warn", "--app-danger"].map((color) =>
          css.getPropertyValue(color).trim(),
        );
        paintPitch(ctx, result.pitch, width, height, duration, fg, colors);
      }
      ctx.textAlign = "left";
      ctx.fillText("0 s", left, height - 5);
      ctx.textAlign = "right";
      ctx.fillText(`${duration.toFixed(1)} s`, width - margin, height - 5);
    };
    repaint();
    const observer = new ResizeObserver(repaint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [duration, logarithmic, result, theme]);
  const ratio = Math.max(0, Math.min(1, time / duration));
  const position = (seconds: number) => {
    const fraction = Math.max(0, Math.min(1, seconds / duration));
    return `calc(${100 * fraction}% + ${left - (left + margin) * fraction}px)`;
  };
  return (
    <div className="debug-plot-frame" data-spectrum={!!result.spectrum}>
      <canvas className="debug-plot" ref={ref} role="img" aria-label={label} />
      {range && (
        <span
          aria-hidden="true"
          className="debug-plot-selection"
          style={{ left: position(range.start), right: `calc(100% - ${position(range.end)})` }}
        />
      )}
      <span
        aria-hidden="true"
        className="debug-plot-cursor"
        style={{ left: `calc(${100 * ratio}% + ${left - (left + margin) * ratio}px)` }}
      />
    </div>
  );
}

export const rangeColors = { raw: "#437fc7", processed: "#b36b20", output: "#ae4479" };

export function RangeSpectrumPlot({
  results,
  logarithmic,
  envelope,
  label,
}: {
  results: AcousticResult[];
  logarithmic: boolean;
  envelope: boolean;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((state) => state.theme);
  useEffect(() => {
    const element = ref.current;
    if (!element || !theme) return;
    const draw = () => {
      const graph = element.getContext("2d");
      const width = Math.min(1400, Math.round(element.clientWidth));
      const height = Math.round(element.clientHeight);
      if (!graph || width < 100 || height < 80) return;
      element.width = width;
      element.height = height;
      const plotWidth = width - left - margin;
      const plotHeight = height - bottomMargin - margin;
      graph.fillStyle = getComputedStyle(element).getPropertyValue("--app-foreground").trim();
      graph.font = "11px system-ui";
      graph.textAlign = "right";
      for (const tick of [0, -30, -60, -90, -120]) {
        graph.fillText(`${tick}`, left - 5, margin + (plotHeight * -tick) / 120 + 4);
      }
      const first = results[0]?.spectrumSummary;
      if (!first) return;
      const max = (first.average.length - 1) * first.hzPerBin;
      graph.strokeStyle = getComputedStyle(element).getPropertyValue("--app-outline").trim();
      graph.strokeRect(left, margin, plotWidth, plotHeight);
      for (const tick of [0, 0.25, 0.5, 0.75, 1]) {
        graph.textAlign = tick === 0 ? "left" : tick === 1 ? "right" : "center";
        const hz = Math.round(frequency(tick, max, logarithmic));
        graph.fillText(
          hz >= 1000 ? `${(hz / 1000).toFixed(1)} kHz` : `${hz} Hz`,
          left + tick * plotWidth,
          height - 5,
        );
      }
      for (const { role, spectrumSummary } of results) {
        if (!spectrumSummary?.frames) continue;
        const values = envelope ? spectrumSummary.envelope : spectrumSummary.average;
        graph.strokeStyle = rangeColors[role];
        graph.beginPath();
        for (let x = 0; x <= plotWidth; x++) {
          const hz = frequency(x / plotWidth, max, logarithmic);
          const bin = Math.min(values.length - 1, Math.round(hz / spectrumSummary.hzPerBin));
          const db = Math.min(0, Math.max(-120, values[bin]!));
          const y = margin + (plotHeight * -db) / 120;
          if (x === 0) graph.moveTo(left, y);
          else graph.lineTo(left + x, y);
        }
        graph.stroke();
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(element);
    return () => resize.disconnect();
  }, [results, logarithmic, envelope, theme]);
  return <canvas className="debug-plot" ref={ref} role="img" aria-label={label} />;
}
