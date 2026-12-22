import { useEffect, useMemo, useRef, useState } from "react";
import type { DebugPitchSnapshot } from "../../../api/debug";
import { useStore } from "../../../store";
import { translate } from "./labels";
import {
  alignedPitch,
  noteFor,
  type Item,
  type Snapshot,
  type SpectrumPair,
  type WavePair,
} from "./protocol";
import type { Preferences } from "./settings";

type Draw = (ctx: CanvasRenderingContext2D, width: number, height: number, colors: Colors) => void;
type Colors = { text: string; outline: string; input: string; output: string; warn: string };
function Canvas({ title, draw }: { title: string; draw: Draw }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useStore((state) => state.theme);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const redraw = () => {
      const width = canvas.clientWidth,
        height = canvas.clientHeight;
      if (!width || !height || document.visibilityState === "hidden") return;
      const scale = Math.min(2, devicePixelRatio);
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(scale, scale);
      ctx.font = "11px system-ui";
      const css = getComputedStyle(canvas);
      const color = (key: string) => css.getPropertyValue(key).trim();
      draw(ctx, width, height, {
        text: color("--app-foreground"),
        outline: color("--app-outline"),
        input: color("--live-input"),
        output: color("--live-output"),
        warn: color("--app-warn"),
      });
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    document.addEventListener("visibilitychange", redraw);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", redraw);
    };
  }, [draw, theme]);
  return <canvas className="live-plot" ref={ref} role="img" aria-label={title} />;
}

function axes(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  colors: Colors,
  start: number,
  end: number,
  label: (fraction: number) => string,
) {
  const left = 52,
    right = Math.max(53, width - 12),
    top = 14,
    bottom = Math.max(15, height - 24);
  const x = (time: number) => left + ((right - left) * (time - start)) / Math.max(0.01, end - start);
  const y = (fraction: number) => bottom - (bottom - top) * fraction;
  ctx.fillStyle = colors.text;
  ctx.strokeStyle = colors.outline;
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    ctx.fillText(label(i / 4), 3, y(i / 4) + 3, left - 7);
    ctx.moveTo(left, y(i / 4));
    ctx.lineTo(right, y(i / 4));
  }
  ctx.stroke();
  ctx.fillText(`${start.toFixed(1)} s`, left, height - 5);
  ctx.textAlign = "right";
  ctx.fillText(`${end.toFixed(1)} s`, right, height - 5);
  ctx.textAlign = "left";
  const clip = () => {
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top + 2);
    ctx.clip();
  };
  return { left, right, top, bottom, x, y, clip };
}

export function PitchTimeline({
  items,
  options,
  lang,
}: {
  items: Item<Snapshot<"pitch">>[];
  options: Preferences;
  lang: string;
}) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const [cursor, setCursor] = useState(100);
  const pitches = useMemo(() => items.flatMap(({ value }) => (value.pitch ? [value.pitch] : [])), [items]);
  const stop = (p: DebugPitchSnapshot) =>
    Math.max(p.rmvpe_first_sample, p.conditioning_first_sample) + (p.frames.length - 1) * p.hop_samples;
  const latest = pitches.at(-1);
  const end = latest ? stop(latest) / latest.sample_rate : 0;
  const start = Math.max(0, end - options.range);
  const tracks = useMemo(
    () => [alignedPitch(pitches, "raw", start), alignedPitch(pitches, "conditioning", start)],
    [pitches, start],
  );
  const at = start + ((end - start) * cursor) / 100;
  const dataAtCursor = tracks.map((track) => {
    const sample = track.find(
      ([time]) =>
        Math.abs(time - at) <= (latest?.hop_samples ?? 160) / (latest?.sample_rate ?? 16000) / 2 + 1e-6,
    );
    return sample ? sample[1] : null;
  });
  if (!latest) return <p>{t("F0 データを待っています", "Waiting for F0 data")}</p>;
  const encode = (hz: number) => (options.units === "hz" ? hz : (noteFor(hz, options.a4)?.midi ?? 69));
  const valid = tracks.flatMap((track) => track.flatMap(([, hz]) => (hz ? [encode(hz)] : [])));
  const step = options.units === "hz" ? 25 : 1;
  const low = Math.floor(Math.min(...valid, options.units === "hz" ? 120 : 55) / step) * step;
  const high = Math.ceil(Math.max(...valid, options.units === "hz" ? 450 : 76) / step) * step;
  const format = (x: number) =>
    options.units === "hz"
      ? `${Math.round(x)} Hz`
      : options.units === "cents"
        ? `${Math.round((x - 69) * 100)} ¢`
        : (noteFor(options.a4 * 2 ** ((x - 69) / 12), options.a4)?.name ?? "");
  const draw: Draw = (ctx, w, h, color) => {
    const g = axes(ctx, w, h, color, start, end, (ratio) => format(low + ratio * (high - low)));
    g.clip();
    ctx.strokeStyle = color.outline;
    for (const pitch of pitches) {
      const x = g.x(pitch.synth_tail_first_sample / pitch.sample_rate);
      ctx.beginPath();
      ctx.moveTo(x, g.top);
      ctx.lineTo(x, g.bottom);
      ctx.stroke();
    }
    tracks.forEach((track, index) => {
      const line = index ? color.output : color.input;
      ctx.strokeStyle = line;
      ctx.fillStyle = line;
      ctx.lineWidth = 1.5;
      let last: [number, number] | null = null;
      for (const [sample, hz] of track) {
        const x = g.x(sample);
        if (!hz) {
          if (hz === 0) ctx.fillRect(x, g.bottom - index * 3 - 1, 2, 2);
          last = null;
          continue;
        }
        const y = g.y((encode(hz) - low) / (high - low));
        if (last && sample - last[0] <= (1.1 * latest.hop_samples) / latest.sample_rate) {
          ctx.beginPath();
          ctx.moveTo(g.x(last[0]), last[1]);
          ctx.lineTo(x, y);
          ctx.stroke();
        } else ctx.fillRect(x, y, 2, 2);
        last = [sample, y];
      }
    });
    ctx.strokeStyle = color.text;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(g.x(at), g.top);
    ctx.lineTo(g.x(at), g.bottom);
    ctx.stroke();
  };
  const text = (hz: number | null) =>
    hz === null
      ? t("欠測", "Missing")
      : hz === 0
        ? t("無声", "Unvoiced")
        : `${hz.toFixed(1)} Hz · ${noteFor(hz, options.a4)?.name}`;
  return (
    <>
      <Canvas title={t("F0 タイムライン", "F0 timeline")} draw={draw} />
      <label className="live-cursor">
        {t("カーソル", "Cursor")}{" "}
        <input
          type="range"
          min={0}
          max={100}
          step={0.1}
          value={cursor}
          onChange={(e) => setCursor(e.target.valueAsNumber)}
        />
      </label>
      <p className="live-legend">
        <span>{at.toFixed(3)} s</span> <span className="live-in">RMVPE {text(dataAtCursor[0] ?? null)}</span>
        <span className="live-out">
          {t("合成条件", "Conditioning")} {text(dataAtCursor[1] ?? null)}
        </span>
      </p>
    </>
  );
}

function audioRange(startBlock: number, endBlock: number, chunk: number, range: number) {
  const end = Math.max(0, endBlock - startBlock + 1) * chunk;
  return { end, start: Math.max(0, end - range) };
}
type AudioProps = { chunk: number; firstBlock: number; options: Preferences; lang: string };
export function WavePlot({
  items,
  chunk,
  firstBlock,
  latency,
  options,
  lang,
}: AudioProps & { items: Item<WavePair>[]; latency: number }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const ends = items.at(-1)?.block ?? firstBlock;
  const { start, end } = audioRange(firstBlock, ends, chunk, options.range);
  const lanes =
    options.lanes === "input"
      ? (["input"] as const)
      : options.lanes === "output"
        ? (["output"] as const)
        : (["input", "output"] as const);
  if (!items.length) return <p>{t("波形データを待っています", "Waiting for waveforms")}</p>;
  const recent = items.filter((item) => (item.block - firstBlock) * chunk > start - chunk);
  const limits = { input: 0.001, output: 0.001 };
  const clips = { input: 0, output: 0 };
  for (const item of recent)
    for (const lane of lanes) {
      clips[lane] += item.value[lane].clips;
      if (options.normalize)
        for (const [min, max] of item.value[lane].peaks) limits[lane] = Math.max(limits[lane], -min, max);
    }
  const draw =
    (names: typeof lanes): Draw =>
    (ctx, w, h, color) => {
      const graph = axes(ctx, w, h, color, start, end, (x) => (2 * x - 1).toFixed(1));
      graph.clip();
      for (const name of names) {
        ctx.strokeStyle = color[name];
        ctx.globalAlpha = names.length > 1 ? 0.74 : 1;
        ctx.beginPath();
        for (const item of recent) {
          const lane = item.value[name];
          const duration = lane.rate ? lane.frames / lane.rate : 0;
          const blockStart =
            (item.block - firstBlock + 1) * chunk - duration - (name === "output" ? latency : 0);
          const limit = options.normalize ? limits[name] : 1;
          const scale = (value: number) => graph.y((1 + (value * options.amplitude) / limit) / 2);
          lane.peaks.forEach(([min, max], index) => {
            const x = graph.x(blockStart + ((index + 0.5) * duration) / lane.peaks.length);
            ctx.moveTo(x, scale(min));
            ctx.lineTo(x, scale(max) + 0.9);
          });
        }
        ctx.stroke();
      }
    };
  const label = (name: "input" | "output") => (name === "input" ? t("入力", "Input") : t("出力", "Output"));
  return (
    <>
      {options.lanes === "overlay" ? (
        <Canvas title={t("波形の重ね合わせ", "Waveform overlay")} draw={draw(lanes)} />
      ) : (
        lanes.map((name) => <Canvas key={name} title={label(name)} draw={draw([name])} />)
      )}
      <p className="live-legend">
        {lanes.map((name) => (
          <span key={name} className={name === "input" ? "live-in" : "live-out"}>
            {label(name)} · {t("クリップ", "Clips")} {clips[name]}
          </span>
        ))}
      </p>
      {!options.compact && (
        <small>
          {t(
            "出力位置をエンジン遅延で補正しています。デバイス実測同期は未計測です。",
            "Output is shifted by the engine delay. Device timing has not been measured.",
          )}{" "}
          {(latency * 1000).toFixed(0)} ms
        </small>
      )}
    </>
  );
}

export function SpectrogramPlot({
  items,
  chunk,
  firstBlock,
  options,
  lang,
}: AudioProps & { items: Item<SpectrumPair>[] }) {
  const t = (ja: string, en: string) => translate(lang, ja, en);
  const { start, end } = audioRange(firstBlock, items.at(-1)?.block ?? firstBlock, chunk, options.range);
  const recent = items.filter((item) => (item.block - firstBlock + 1) * chunk >= start);
  if (!recent.length) return <p>{t("スペクトルデータを待っています", "Waiting for spectra")}</p>;
  const lanes =
    options.lanes === "input"
      ? (["input"] as const)
      : options.lanes === "output"
        ? (["output"] as const)
        : (["input", "output"] as const);
  const draw =
    (name: "input" | "output"): Draw =>
    (ctx, w, h, color) => {
      const cap = Math.min(options.maxHz, (recent.at(-1)?.value[name]?.rate ?? 48000) / 2);
      const freq = (y: number) => (options.logarithmic ? 40 * (cap / 40) ** y : cap * y);
      const graph = axes(ctx, w, h, color, start, end, (p) => `${Math.round(freq(p))} Hz`);
      graph.clip();
      for (const item of recent) {
        const spectrum = item.value[name];
        if (!spectrum) continue;
        const blockEnd = (item.block - firstBlock + 1) * chunk;
        const width = Math.max(2, graph.x(blockEnd) - graph.x(blockEnd - 0.025));
        const bins = Math.min(256, graph.bottom - graph.top);
        const height = (graph.bottom - graph.top) / bins;
        for (let i = 0; i < bins; i++) {
          const bin = Math.min(
            spectrum.db.length - 1,
            Math.round((freq(i / bins) * spectrum.fft) / spectrum.rate),
          );
          const db = spectrum.db[bin];
          if (db === undefined || db < options.floor) continue;
          const level = Math.min(1, (db - options.floor) / -options.floor);
          ctx.fillStyle = `hsl(${245 - level * 205} 86% ${23 + 44 * level}%)`;
          ctx.fillRect(graph.x(blockEnd) - width, graph.y((i + 1) / bins), width, height + 1);
        }
      }
    };
  return (
    <>
      {lanes.map((name) => (
        <figure key={name}>
          <figcaption>{name === "input" ? t("入力", "Input") : t("出力", "Output")}</figcaption>
          <Canvas
            title={
              name === "input"
                ? t("入力スペクトログラム", "Input spectrogram")
                : t("出力スペクトログラム", "Output spectrogram")
            }
            draw={draw(name)}
          />
        </figure>
      ))}
      <div className="live-color-scale">
        <span>{options.floor} dBFS</span>
        <span>0 dBFS</span>
      </div>
      {!options.compact && (
        <small>
          {t(
            "各列は取得したチャンク末尾の 25 ms です。空白は未採取の区間です。",
            "Each column is the final 25 ms of a sampled block. Blank intervals were not sampled.",
          )}
        </small>
      )}
    </>
  );
}

export function OccupancyPlot({
  items,
  options,
  lang,
}: {
  items: Item<Snapshot<"buffers">>[];
  options: Preferences;
  lang: string;
}) {
  if (!items.length) return null;
  const end = (items.at(-1)?.ms ?? 0) / 1000;
  const start = Math.max(0, end - options.range);
  const draw: Draw = (ctx, w, h, color) => {
    const g = axes(ctx, w, h, color, start, end, (p) => `${Math.round(p * 100)}%`);
    g.clip();
    ctx.strokeStyle = color.warn;
    ctx.beginPath();
    ctx.moveTo(g.left, g.y(options.threshold / 100));
    ctx.lineTo(g.right, g.y(options.threshold / 100));
    ctx.stroke();
    for (const [name, key] of [
      ["input", "device_input"],
      ["output", "device_output"],
    ] as const) {
      ctx.strokeStyle = color[name];
      ctx.beginPath();
      let connected = false;
      for (const item of items) {
        const ring = item.value.queues[key];
        if (!ring?.capacity_frames || item.ms / 1000 < start) {
          connected = false;
          continue;
        }
        const x = g.x(item.ms / 1000),
          y = g.y(ring.frames / ring.capacity_frames);
        if (connected) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        connected = true;
      }
      ctx.stroke();
    }
  };
  return <Canvas title={translate(lang, "入出力キュー占有率", "Input/output ring occupancy")} draw={draw} />;
}
