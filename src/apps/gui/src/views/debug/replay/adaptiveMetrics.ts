export const ADAPTIVE_VERSION = 2;
export const COARSE_SHIFTS = [0, -3, -2, -1, 1, 2, 3];
export const MAX_CALIBRATION_TRIALS = COARSE_SHIFTS.length + 2;
export const MAX_HOLDOUT_TRIALS = 4;

export interface TrialWindow {
  distance: number | null;
  distance90: number | null;
  hits: number;
  weight: number | null;
  p95: number | null;
  voicing: number | null;
  voiced: number;
  rms: number;
  clip: number;
}

export interface TrialMetrics {
  shift: number;
  calibration: TrialWindow;
  holdout: TrialWindow | null;
  rtf: number;
  holdout_rtf?: number;
}

export function quantile(data: number[], q: number): number | null {
  if (!data.length) return null;
  data.sort((a, b) => a - b);
  const position = q * (data.length - 1);
  const lower = Math.floor(position);
  const tail = position - lower;
  return data[lower]! * (1 - tail) + data[Math.ceil(position)]! * tail;
}

function comparable(trial: TrialWindow) {
  return trial.voiced >= 10 && trial.p95 !== null && trial.voicing !== null;
}

function quality(trial: TrialWindow, base: TrialWindow) {
  return (
    trial.p95! <= base.p95! + 50 &&
    trial.voicing! >= base.voicing! - 5 &&
    trial.clip <= base.clip + 0.001 &&
    trial.rms >= -60 &&
    Math.abs(trial.rms - base.rms) <= 6
  );
}

function comparableSearch(trial: TrialWindow, base: TrialWindow) {
  return (
    trial.hits >= 5 &&
    trial.hits === base.hits &&
    trial.distance !== null &&
    trial.distance90 !== null &&
    base.distance !== null &&
    base.distance90 !== null &&
    base.distance > 0
  );
}

export type TrialDecision =
  "baseline" | "insufficient" | "noIndex" | "quality" | "time" | "holdout" | "eligible" | "unvalidated";

function assessWindow(trial: TrialWindow, base: TrialWindow, rtf: number, baseRtf: number): TrialDecision {
  if (!comparable(trial) || !comparable(base)) return "insufficient";
  if (!quality(trial, base)) return "quality";
  if (rtf > Math.max(1, baseRtf * 1.2)) return "time";
  if (trial.distance === null && base.distance === null) return "noIndex";
  if (!comparableSearch(trial, base)) return "insufficient";
  return trial.distance! <= base.distance! * 0.98 && trial.distance90! <= base.distance90! * 1.05
    ? "eligible"
    : "holdout";
}

function assessCalibration(trial: TrialMetrics, base: TrialMetrics) {
  return assessWindow(trial.calibration, base.calibration, trial.rtf, base.rtf);
}

function byCalibration(a: TrialMetrics, b: TrialMetrics) {
  const distance = (a.calibration.distance ?? Infinity) - (b.calibration.distance ?? Infinity);
  return distance || Math.abs(a.shift) - Math.abs(b.shift) || a.shift - b.shift;
}

export function calibrationCandidates(trials: TrialMetrics[], includeWithoutIndex = false) {
  const base = trials.find((trial) => trial.shift === 0);
  if (!base) return [];
  return trials
    .filter((trial) => {
      if (trial.shift === 0) return false;
      const decision = assessCalibration(trial, base);
      return decision === "eligible" || (includeWithoutIndex && decision === "noIndex");
    })
    .sort(byCalibration);
}

export function assess(trial: TrialMetrics, base: TrialMetrics): TrialDecision {
  if (trial.shift === 0) {
    if (!trial.holdout) return "unvalidated";
    return comparable(trial.calibration) && comparable(trial.holdout) ? "baseline" : "insufficient";
  }
  const calibration = assessCalibration(trial, base);
  if (calibration !== "eligible" && calibration !== "noIndex") return calibration;
  if (!trial.holdout || !base.holdout) return "unvalidated";
  const validation = assessWindow(
    trial.holdout,
    base.holdout,
    trial.holdout_rtf ?? trial.rtf,
    base.holdout_rtf ?? base.rtf,
  );
  return validation === "eligible" && calibration === "noIndex" ? "noIndex" : validation;
}

export function recommend(trials: TrialMetrics[]) {
  const base = trials.find((trial) => trial.shift === 0);
  if (!base || assess(base, base) !== "baseline") return null;
  const eligible = trials.filter((trial) => assess(trial, base) === "eligible").sort(byCalibration);
  return eligible[0]?.shift ?? 0;
}
