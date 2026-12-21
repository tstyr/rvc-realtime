import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assess,
  calibrationCandidates,
  COARSE_SHIFTS,
  quantile,
  recommend,
} from "../src/views/debug/replay/adaptiveMetrics.ts";

const window = {
  distance: 100,
  distance90: 200,
  hits: 15,
  weight: 0.4,
  p95: 80,
  voicing: 97,
  voiced: 80,
  rms: -18,
  clip: 0,
};
const baseline = { shift: 0, calibration: window, holdout: window, rtf: 0.8 };
const candidate = {
  shift: -1,
  calibration: { ...window, distance: 93 },
  holdout: { ...window, distance: 96 },
  rtf: 0.9,
};

test("a deterministic baseline and the complete coarse grid precede refinement", () => {
  assert.equal(COARSE_SHIFTS[0], 0);
  assert.deepEqual(
    [...COARSE_SHIFTS].sort((a, b) => a - b),
    [-3, -2, -1, 0, 1, 2, 3],
  );
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([5, 1, 3, 2], 0.5), 2.5);
  assert.equal(recommend([baseline, candidate]), -1);
  assert.equal(recommend([baseline, candidate, { ...candidate, shift: 1 }]), -1);
});

test("validation can veto a calibration improvement", () => {
  const overfit = { ...candidate, holdout: { ...candidate.holdout, distance: 101 } };
  assert.equal(assess(overfit, baseline), "holdout");
  assert.equal(recommend([baseline, overfit]), 0);
  assert.equal(assess({ ...candidate, holdout: { ...candidate.holdout, clip: 0.015 } }, baseline), "quality");
  assert.equal(assess({ ...candidate, rtf: 1.1 }, baseline), "time");
});

test("missing data remains missing and cannot create a recommendation", () => {
  const missing = { ...window, distance: null, distance90: null, hits: 0 };
  const noIndex = { ...baseline, calibration: missing, holdout: missing };
  assert.equal(assess({ ...noIndex, shift: 2 }, noIndex), "noIndex");
  assert.equal(recommend([noIndex, { ...noIndex, shift: 2 }]), 0);
  assert.equal(recommend([{ ...baseline, holdout: { ...window, voiced: 0, p95: null } }]), null);
  assert.equal(
    assess({ ...candidate, holdout: { ...candidate.holdout, hits: 14 } }, baseline),
    "insufficient",
  );
});

test("only calibration ranks the shortlist, even when holdout data exists", () => {
  const failedValidation = { ...candidate, holdout: { ...window, distance: 108 } };
  const validationOnly = { ...candidate, shift: 2, calibration: { ...window, distance: 101 } };
  const pending = { ...baseline, holdout: null };
  assert.deepEqual(
    calibrationCandidates([pending, failedValidation, validationOnly]).map((row) => row.shift),
    [-1],
  );
  assert.equal(assess(failedValidation, pending), "unvalidated");
  assert.equal(recommend([pending, failedValidation]), null);
  assert.equal(recommend([baseline, failedValidation, validationOnly]), 0);
  assert.equal(assess({ ...candidate, holdout_rtf: 1.3 }, { ...baseline, holdout_rtf: 0.8 }), "time");
});
