import { lazy, Suspense, useEffect, useState } from "react";
import type { ReplayF0Trace, ReplayFeatureFrame, ReplayManifest } from "../../../api/debug";
import { useStore } from "../../../store";
import { waveformLevels } from "../acoustics/analysis";
import { decodeWave, MAX_WAV_SECONDS } from "../acoustics/wav";
import { saveBlob } from "../export";
import { debugText } from "../strings";
import { quantile } from "./adaptiveMetrics";
import { ReplayAudio } from "./ReplayPanel";

const SharedFeaturePlot = lazy(() => import("./SharedFeaturePlot"));
type FeatureStage = "input" | "mixed" | "protected";
type Run = {
  id: number;
  wav: Blob;
  manifest: ReplayManifest;
  features: ReplayFeatureFrame[];
  trace: ReplayF0Trace | null;
};

function measure(take: Run) {
  const { manifest, features, trace } = take;
  const distances = features
    .filter((frame) => frame.hits.length)
    .map((frame) => Math.min(...frame.hits.map((hit) => hit[1])));
  const rawPitch =
    trace?.frames.map(([input]) => input).filter((value): value is number => value !== null && value > 0) ??
    [];
  return {
    input_seconds: manifest.input_frames / manifest.sample_rate,
    sampled_feature_frames: features.length,
    sampled_index_hits: distances.length,
    distance_l2_squared_median: quantile(distances, 0.5),
    distance_l2_squared_p90: quantile(distances, 0.9),
    rmvpe_input_median_hz: quantile(rawPitch, 0.5),
    rtf:
      ((manifest.process_ms + (manifest.formant_ms ?? 0)) * manifest.sample_rate) /
      (1000 * manifest.input_frames),
  };
}

async function outputRms({ wav, manifest }: Run) {
  const wave = decodeWave(await wav.arrayBuffer(), MAX_WAV_SECONDS + 1);
  return waveformLevels({ ...wave, samples: wave.samples.subarray(manifest.latency_samples) }).rms_dbfs;
}

export default function ReplayPairPanel({
  baseline,
  current,
  file,
  modelNames,
  onBack,
  onPitch,
}: {
  baseline: Run;
  current: Run;
  file: File;
  modelNames: Record<string, string>;
  onBack: () => void;
  onPitch: (shift: number) => void;
}) {
  const t = debugText(useStore((s) => s.lang));
  const [stage, setStage] = useState<FeatureStage>("input");
  const [showPca, setShowPca] = useState(false);
  const [levelMatch, setLevelMatch] = useState(false);
  const [volumes, setVolumes] = useState<[number, number] | null>();
  const a = baseline.manifest;
  const b = current.manifest;
  const sameInput = a.input_pcm_sha256 === b.input_pcm_sha256 && a.sample_rate === b.sample_rate;
  const sameExtractor = Boolean(
    a.feature_extractor_sha256 &&
    a.feature_extractor_sha256 === b.feature_extractor_sha256 &&
    a.backend === b.backend &&
    a.version === b.version &&
    a.commit === b.commit &&
    a.settings.global.precision === b.settings.global.precision,
  );
  const sameIndex = sameExtractor && Boolean(a.index_sha256 && a.index_sha256 === b.index_sha256);
  const first = measure(baseline);
  const second = measure(current);
  const medianMatch =
    first.rmvpe_input_median_hz && second.rmvpe_input_median_hz && b.has_f0
      ? Math.round(120 * Math.log2(first.rmvpe_input_median_hz / second.rmvpe_input_median_hz)) / 10
      : null;
  const canSetPitch = !sameInput && medianMatch !== null && Math.abs(medianMatch) <= 48;

  useEffect(() => {
    if (!levelMatch) return;
    let currentRequest = true;
    void Promise.all([outputRms(baseline), outputRms(current)]).then(
      ([first, second]) => {
        if (!currentRequest) return;
        if (!Number.isFinite(first) || !Number.isFinite(second) || Math.min(first, second) < -80) {
          setVolumes(null);
          return;
        }
        const target = Math.min(first, second);
        setVolumes([10 ** ((target - first) / 20), 10 ** ((target - second) / 20)]);
      },
      () => {
        if (currentRequest) setVolumes(null);
      },
    );
    return () => {
      currentRequest = false;
    };
  }, [baseline, current, levelMatch]);

  const report = () => {
    const data = {
      schema_version: 1,
      same_input: sameInput,
      shared_feature_extractor: sameExtractor,
      same_index: sameIndex,
      input_f0_median_match_semitones: canSetPitch ? medianMatch : null,
      baseline: { manifest: a, measurements: first },
      comparison: { manifest: b, measurements: second },
    };
    saveBlob(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      "rvc-replay-comparison.json",
    );
  };
  const display = (value: number | undefined | null, digits = 1) => value?.toFixed(digits) ?? t.none;
  const indexRatio = (manifest: ReplayManifest) =>
    manifest.index_revision == null ? t.none : display(manifest.settings.model?.index_ratio, 2);
  const rows = [
    [
      t.replayModel,
      modelNames[a.settings.model_id ?? ""] ?? t.none,
      modelNames[b.settings.model_id ?? ""] ?? t.none,
    ],
    [t.replayBackend, a.description, b.description],
    [t.replayPitch, display(a.settings.model?.pitch_shift), display(b.settings.model?.pitch_shift)],
    [t.replayFormant, display(a.formant_shift), display(b.formant_shift)],
    [t.replayIndexRatio, indexRatio(a), indexRatio(b)],
    [t.replayProtect, display(a.settings.model?.protect, 2), display(b.settings.model?.protect, 2)],
    [t.replayChunk, display(a.settings.model?.chunk_sec, 2), display(b.settings.model?.chunk_sec, 2)],
    [t.replayContext, display(a.settings.model?.context_sec, 2), display(b.settings.model?.context_sec, 2)],
    [t.replayPairDuration, display(first.input_seconds, 2), display(second.input_seconds, 2)],
    [t.replayPairFeatures, first.sampled_feature_frames, second.sampled_feature_frames],
    [t.replayPairHits, first.sampled_index_hits, second.sampled_index_hits],
    [
      t.sharedDistance,
      `${display(first.distance_l2_squared_median, 3)} / ${display(first.distance_l2_squared_p90, 3)}`,
      `${display(second.distance_l2_squared_median, 3)} / ${display(second.distance_l2_squared_p90, 3)}`,
    ],
    [t.replayPairMedianF0, display(first.rmvpe_input_median_hz), display(second.rmvpe_input_median_hz)],
    ["RTF", display(first.rtf, 3), display(second.rtf, 3)],
  ];
  return (
    <section className="stack" data-testid="replay-pair">
      <h3>{t.replayPairTitle}</h3>
      <div className="row">
        <button onClick={onBack}>{t.back}</button>
        <button onClick={report}>{t.saveJson}</button>
        {canSetPitch && (
          <button onClick={() => onPitch(medianMatch)}>
            {t.replayPairMatch} {medianMatch}
          </button>
        )}
      </div>
      <p className="muted">{sameInput ? t.replayPairSame : t.replayPairDifferent}</p>
      {canSetPitch && <p className="muted">{t.replayPairMatchGuide}</p>}
      <div className="debug-table-scroll">
        <table>
          <thead>
            <tr>
              <td />
              <th>{t.adaptiveBaseline}</th>
              <th>{t.sharedCurrent}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, first, second]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{first}</td>
                <td>{second}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!sameIndex && <p className="muted">{t.replayPairIndependentIndex}</p>}
      <label>
        <input
          type="checkbox"
          checked={levelMatch}
          onChange={(event) => setLevelMatch(event.target.checked)}
        />{" "}
        {t.levelMatch}
      </label>
      {levelMatch && volumes === undefined && <p role="status">{t.analyzing}</p>}
      {levelMatch && volumes === null && <p role="status">{t.replayPairNoLevel}</p>}
      <ReplayAudio
        file={file}
        takes={[
          { id: 1, wav: baseline.wav, manifest: a, volume: levelMatch ? volumes?.[0] : undefined },
          { id: 2, wav: current.wav, manifest: b, volume: levelMatch ? volumes?.[1] : undefined },
        ]}
        synchronize={sameInput}
      />
      {sameExtractor ? (
        <details onToggle={(event) => setShowPca(event.currentTarget.open)}>
          <summary>{sameInput ? t.sharedFeatures : t.replayPairShared}</summary>
          <label>
            {t.featureView}{" "}
            <select value={stage} onChange={(event) => setStage(event.target.value as FeatureStage)}>
              <option value="input">{t.featureInput}</option>
              <option value="mixed">{t.featureMixed}</option>
              <option value="protected">{t.featureProtected}</option>
            </select>
          </label>
          {showPca && (
            <Suspense fallback={<p role="status">{t.loading}</p>}>
              <SharedFeaturePlot
                frames={current.features}
                reference={baseline.features}
                stage={stage}
                independent={!sameInput}
                showDistances={false}
              />
            </Suspense>
          )}
        </details>
      ) : (
        <p className="muted">{t.replayPairNoPca}</p>
      )}
    </section>
  );
}
