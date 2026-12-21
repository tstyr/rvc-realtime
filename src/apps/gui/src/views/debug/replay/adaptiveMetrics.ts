export const ADAPTIVE_VERSION = 1;
export const COARSE_SHIFTS = [0, -3, -2, -1, 1, 2, 3];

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
  holdout: TrialWindow;
  rtf: number;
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
    comparable(trial) &&
    comparable(base) &&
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
    base.distance !== null &&
    base.distance > 0
  );
}

export type TrialDecision =
  "baseline" | "insufficient" | "noIndex" | "quality" | "time" | "holdout" | "eligible";

export function assess(trial: TrialMetrics, base: TrialMetrics): TrialDecision {
  if (![base.calibration, base.holdout, trial.calibration, trial.holdout].every(comparable)) {
    return "insufficient";
  }
  if (trial.shift === 0) return "baseline";
  if (!quality(trial.calibration, base.calibration) || !quality(trial.holdout, base.holdout)) {
    return "quality";
  }
  if (trial.rtf > Math.max(1, base.rtf * 1.2)) return "time";
  if (base.calibration.distance === null && base.holdout.distance === null) return "noIndex";
  if (
    !comparableSearch(trial.calibration, base.calibration) ||
    !comparableSearch(trial.holdout, base.holdout)
  )
    return "insufficient";
  const improved = (row: TrialWindow, reference: TrialWindow) =>
    row.distance! <= reference.distance! * 0.98 && row.distance90! <= reference.distance90! * 1.05;
  return improved(trial.calibration, base.calibration) && improved(trial.holdout, base.holdout)
    ? "eligible"
    : "holdout";
}

export function recommend(trials: TrialMetrics[]) {
  const base = trials.find((trial) => trial.shift === 0);
  if (!base || assess(base, base) !== "baseline") return null;
  const eligible = trials.filter((trial) => assess(trial, base) === "eligible");
  // Select by the calibration metric. The holdout can veto a candidate.
  eligible.sort(
    (a, b) =>
      a.calibration.distance! - b.calibration.distance! ||
      Math.abs(a.shift) - Math.abs(b.shift) ||
      a.shift - b.shift,
  );
  return eligible[0]?.shift ?? 0;
}
