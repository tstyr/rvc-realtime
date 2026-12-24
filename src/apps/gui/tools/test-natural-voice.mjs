import assert from "node:assert/strict";
import test from "node:test";
import { currentPreset, PRESET_IDS, PRESETS, qualityOf, QUALITY_OFF } from "../src/quality.ts";
import { blindResult, signTest } from "../src/views/debug/replay/blindTrial.ts";
import {
  chunkSeries,
  columns,
  f0Series,
  indexSeries,
  qualitySummary,
  valueAt,
} from "../src/views/debug/replay/qualityMetrics.ts";

const model = { pitch_shift: 3, index_ratio: 0.5, speaker_id: 0, protect: 0.33 };

test("every preset is recognised and leaves the other model settings alone", () => {
  const ids = PRESET_IDS.map((id) => currentPreset({ ...model, ...PRESETS[id] }));
  assert.deepEqual(ids, PRESET_IDS);
  for (const preset of Object.values(PRESETS))
    for (const key of Object.keys(model)) assert.equal(key in preset, false);
});

test("Original keeps the existing conversion path and matches settings from an older server", () => {
  assert.deepEqual(qualityOf(PRESETS.original), QUALITY_OFF);
  assert.equal(currentPreset({ ...model, chunk_sec: 0.08, context_sec: 0.4 }), "original");
  assert.equal(currentPreset({ ...model, chunk_sec: 0.1, context_sec: 0.4 }), null);
});

test("experimental options are not part of any preset and make the setting a custom one", () => {
  for (const preset of Object.values(PRESETS)) {
    assert.equal(preset.coherent_chunks, false);
    assert.equal(preset.steady_sola, false);
  }
  assert.equal(currentPreset({ ...model, ...PRESETS.natural, coherent_chunks: true }), null);
  assert.equal(currentPreset({ ...model, ...PRESETS.natural, steady_sola: true }), null);
  assert.equal(currentPreset({ ...model, ...PRESETS.natural, adaptive_index: 0.95 }), null);
});

test("the presets other than Original use the options that were preferred by ear", () => {
  for (const id of PRESET_IDS.filter((id) => id !== "original")) {
    assert.equal(PRESETS[id].unvoiced_f0, true);
    assert.equal(PRESETS[id].adaptive_index, 1);
  }
});

const chunk = (sample, sola_score, sola_offset_ms, total_ms) => ({
  sample,
  sola_score,
  sola_offset_ms,
  total_ms,
  index_ms: 1,
  sola_ms: 0.5,
  loudness_ms: 0,
  resample_ms: 0.25,
});
const trace = {
  schema_version: 1,
  hop_samples: 160,
  chunks: [chunk(1280, 0, 0, 900), chunk(2560, 0.5, 2, 30), chunk(3840, 0.9, 5, 40)],
  index: [null, [1.2, 0.8, 0.4, 1], [1.6, 0, 0.1, 0.33]],
};

test("summarises the recorded processing without the first chunk and without missing frames", () => {
  const summary = qualitySummary(trace);
  assert.equal(summary.chunks, 3);
  assert.equal(summary.sola_score, 0.7);
  assert.equal(summary.sola_move_ms, 2.5);
  assert.equal(summary.times.total_ms.mean, 35);
  assert.equal(summary.index_share, 0.25);
  assert(Math.abs(summary.protect - 0.335) < 1e-9);
  const empty = qualitySummary({ ...trace, chunks: [], index: [] });
  assert.equal(empty.sola_score, null);
  assert.equal(empty.index_share, null);
});

test("series keep gaps, undo the pitch shift and turn protect into a reduction", () => {
  const f0 = {
    sample_rate: 16000,
    hop_samples: 160,
    pitch_shift: 12,
    frames: [
      [100, 200, 40],
      [0, 210, 41],
      [null, null, null],
    ],
  };
  assert.deepEqual(
    f0Series(f0, "raw").map(({ value }) => value),
    [100, null, null],
  );
  assert.deepEqual(
    f0Series(f0, "conditioning").map(({ value }) => value),
    [100, 105, null],
  );
  assert.deepEqual(
    indexSeries(trace, "protect").map(({ value }) => value && Number(value.toFixed(2))),
    [null, 0, 0.67],
  );
  assert.deepEqual(
    chunkSeries(trace, "sola_score").map(({ time }) => time),
    [0.08, 0.16, 0.24],
  );
});

test("thinning for the screen keeps short peaks, and the cursor reads the nearest point", () => {
  const series = Array.from({ length: 1000 }, (_, i) => ({ time: i / 100, value: i === 501 ? 9 : 1 }));
  series[700].value = null;
  const thinned = columns(series, 10, 100);
  assert.equal(thinned.length, 100);
  assert.deepEqual(thinned[50], [1, 9]);
  assert.equal(valueAt(series, 5.012), 9);
  assert.equal(valueAt(series, 7), null);
  assert.equal(valueAt(series, 99), 1);
  assert.equal(valueAt([], 1), null);
});

test("blind answers are counted for the take, not for the letter", () => {
  const result = blindResult([
    { first: 0, choice: "x" },
    { first: 1, choice: "x" },
    { first: 0, choice: "y" },
    { first: 1, choice: "same" },
  ]);
  assert.deepEqual([result.trials, result.baseline, result.comparison, result.same], [4, 1, 2, 1]);
  assert.equal(signTest(0, 0), null);
  assert.equal(signTest(5, 5), 1);
  assert(Math.abs(signTest(1, 9) - 0.021484375) < 1e-12);
});
