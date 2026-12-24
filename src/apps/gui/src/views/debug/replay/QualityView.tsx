import { useMemo, useState } from "react";
import type { ReplayF0Trace, ReplayManifest, ReplayQualityTrace } from "../../../api/debug";
import { qualityOf } from "../../../quality";
import { useStore } from "../../../store";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import BlindTest from "./BlindTest";
import QualityPlot, { type QualityLine } from "./QualityPlot";
import { chunkSeries, f0Series, indexSeries, qualitySummary, TIME_KEYS, type Series } from "./qualityMetrics";
import { ReplayAudio } from "./ReplayPanel";

export interface QualityTake {
  id: number;
  wav: Blob;
  manifest: ReplayManifest;
  trace: ReplayF0Trace | null;
  quality: ReplayQualityTrace;
}

const UNIT: [number, number] = [0, 1];
const SIGNED: [number, number] = [-1, 1];
const hz = (value: number) => `${Math.round(value)} Hz`;
const ratio = (value: number) => value.toFixed(2);
const ms = (value: number) => `${value.toFixed(1)} ms`;

/** 自然さの処理が実際に何をしたかを、同じ時間軸のグラフと処理時間の表で見る。同じ入力の試行があれば重ねる。 */
export default function QualityView({
  take,
  reference,
  file,
  onBack,
}: {
  take: QualityTake;
  reference: QualityTake | null;
  file: File;
  onBack: () => void;
}) {
  const t = debugText(useStore((s) => s.lang));
  const [time, setTime] = useState(0);
  const [blind, setBlind] = useState(false);
  const duration = take.manifest.input_frames / take.manifest.sample_rate;
  const plots = useMemo(() => {
    // 色は試行に付ける: 基準がいつも同じ色、今回がいつも同じ色
    const pair = (read: (item: QualityTake) => Series | null): QualityLine[] => {
      const lines: QualityLine[] = [];
      const add = (item: QualityTake | null, color: string) => {
        const points = item && read(item);
        if (item && points?.some(({ value }) => value !== null))
          lines.push({ label: `${t.replayTake} ${item.id}`, color, points });
      };
      add(reference, "--plot-reference");
      add(take, "--plot-current");
      return lines;
    };
    const f0 = pair(({ trace }) => trace && f0Series(trace, "conditioning"));
    // 補正の無い所では重なるので、破線の推定値を最後に描く
    if (take.trace)
      f0.push({
        label: t.qualityF0Raw,
        color: "--app-foreground",
        dash: [3, 4],
        points: f0Series(take.trace, "raw"),
      });
    return [
      { title: t.qualityF0, lines: f0, format: hz, none: t.unvoiced },
      {
        title: t.qualityShare,
        lines: pair(({ quality }) => indexSeries(quality, "share")),
        format: ratio,
        range: UNIT,
      },
      {
        title: t.qualityConfidence,
        lines: pair(({ quality }) => indexSeries(quality, "confidence")),
        format: ratio,
        range: UNIT,
      },
      {
        title: t.qualityProtect,
        lines: pair(({ quality }) => indexSeries(quality, "protect")),
        format: ratio,
        range: UNIT,
      },
      {
        title: t.qualityScore,
        lines: pair(({ quality }) => chunkSeries(quality, "sola_score")),
        format: ratio,
        range: SIGNED,
      },
      { title: t.qualityTime, lines: pair(({ quality }) => chunkSeries(quality, "total_ms")), format: ms },
    ];
  }, [t, take, reference]);
  const items = reference ? [reference, take] : [take];
  const summaries = items.map(({ quality }) => qualitySummary(quality));
  const number = (value: number | null, digits: number, unit = "") =>
    value === null ? t.none : `${value.toFixed(digits)}${unit}`;
  const onOff = (value: boolean) => (value ? t.qualityOn : t.qualityOff);
  const options = items.map(({ manifest }) => qualityOf(manifest.settings.model ?? {}));
  const rows: [string, string[]][] = [
    [t.qualityCoherent, options.map((o) => onOff(o.coherent_chunks))],
    [t.qualitySteady, options.map((o) => onOff(o.steady_sola))],
    [t.qualityUnvoiced, options.map((o) => onOff(o.unvoiced_f0))],
    [t.qualityAdaptive, options.map((o) => o.adaptive_index.toFixed(2))],
    [t.qualityScoreMedian, summaries.map((s) => number(s.sola_score, 3))],
    [t.qualityMove, summaries.map((s) => number(s.sola_move_ms, 2, " ms"))],
    [t.qualityShare, summaries.map((s) => number(s.index_share, 3))],
    [t.qualityConfidence, summaries.map((s) => number(s.index_confidence, 3))],
    [t.qualityProtect, summaries.map((s) => number(s.protect, 3))],
    ...TIME_KEYS.map((key): [string, string[]] => [
      t[`quality_${key}`],
      summaries.map((s) => `${number(s.times[key].mean, 3)} / ${number(s.times[key].p95, 3)} ms`),
    ]),
    [
      t.replayFormantTime,
      items.map(({ manifest }) =>
        manifest.formant_ms === undefined || !manifest.chunks
          ? t.none
          : `${(manifest.formant_ms / manifest.chunks).toFixed(3)} ms`,
      ),
    ],
  ];
  return (
    <section className="stack" data-testid="quality-view">
      <h3>{t.qualityTitle}</h3>
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button
          onClick={() =>
            saveBlob(
              new Blob(
                [
                  JSON.stringify(
                    items.map(({ manifest, quality }, i) => ({ manifest, summary: summaries[i], quality })),
                  ),
                ],
                { type: "application/json" },
              ),
              "rvc-replay-quality.json",
            )
          }
        >
          {t.saveJson}
        </button>
      </div>
      <ReplayAudio file={file} takes={items} />
      {reference ? (
        <details onToggle={(event) => setBlind(event.currentTarget.open)}>
          <summary data-testid="blind-open">{t.blindTitle}</summary>
          {blind && <BlindTest baseline={reference} comparison={take} />}
        </details>
      ) : (
        <p className="muted">{t.qualityNoReference}</p>
      )}
      <label>
        {t.cursor} {time.toFixed(2)} s{" "}
        <input
          type="range"
          min={0}
          max={duration}
          step={0.01}
          value={time}
          onChange={(event) => setTime(Number(event.target.value))}
        />
      </label>
      {plots.map(({ title, lines, format, range, none = t.none }) =>
        lines.length ? (
          <QualityPlot
            key={title}
            title={title}
            lines={lines}
            format={format}
            range={range}
            duration={duration}
            time={time}
            onTime={setTime}
            none={none}
          />
        ) : (
          <p key={title} className="muted">
            {title}: {t.none}
          </p>
        ),
      )}
      <p className="muted">{t.qualityPlotNote}</p>
      <div className="debug-table-scroll">
        <table data-testid="quality-summary">
          <thead>
            <tr>
              <td />
              {items.map(({ id }) => (
                <th key={id}>
                  {t.replayTake} {id}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, values]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {values.map((value, i) => (
                  <td key={items[i]!.id}>{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">{t.qualityTimeNote}</p>
    </section>
  );
}
