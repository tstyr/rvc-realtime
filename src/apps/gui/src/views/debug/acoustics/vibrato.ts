const WINDOW_MS = 1500;
const MIN_VOICED_MS = 800;
const DEPTH_FLOOR_CENTS = 16;
const MIN_FIT = 0.65;

function voiced(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

export function vibratoSpan(input: Float32Array, output: Float32Array, frame: number, hopMs: number) {
  const length = Math.min(input.length, output.length);
  const window = Math.min(length, Math.floor(WINDOW_MS / hopMs));
  const first = Math.max(0, Math.min(length - window, frame - Math.floor(window / 2)));
  let start = first;
  let bestStart = first;
  let bestEnd = first;
  for (let end = first; end <= first + window; end++) {
    if (end < first + window && voiced(input[end]) && voiced(output[end])) continue;
    if (end - start > bestEnd - bestStart) {
      bestStart = start;
      bestEnd = end;
    }
    start = end + 1;
  }
  return (bestEnd - bestStart - 1) * hopMs >= MIN_VOICED_MS ? ([bestStart, bestEnd] as const) : null;
}

// Remove constant transposition and linear pitch drift before fitting periodic variation.
function detrend(values: Float64Array) {
  const n = values.length;
  const center = (n - 1) * 0.5;
  let sum = 0;
  let timeSum = 0;
  for (const [i, value] of values.entries()) {
    sum += value;
    timeSum += (i - center) * value;
  }
  const mean = sum / n;
  const slope = (12 * timeSum) / (n * (n * n - 1));
  for (let i = 0; i < n; i++) values[i] = values[i]! - mean - (i - center) * slope;
}

export function estimateVibrato(values: Float32Array, hopMs: number) {
  if ((values.length - 1) * hopMs < MIN_VOICED_MS || !values.every(voiced)) return null;
  const cents = Float64Array.from(values, (value) => 1200 * Math.log2(value));
  detrend(cents);
  const total = cents.reduce((sum, value) => sum + value * value, 0);
  if (total < cents.length * (DEPTH_FLOOR_CENTS / 4) ** 2) return null;

  let best = { hz: 0, depth: 0, fit: 0 };
  const sine = new Float64Array(cents.length);
  const cosine = new Float64Array(cents.length);
  // Search slightly beyond the displayed band so that an out-of-band peak is rejected.
  for (let tenths = 25; tenths <= 95; tenths++) {
    const phaseStep = (2 * Math.PI * tenths * hopMs) / 10_000;
    for (let i = 0; i < cents.length; i++) {
      sine[i] = Math.sin(i * phaseStep);
      cosine[i] = Math.cos(i * phaseStep);
    }
    detrend(sine);
    detrend(cosine);
    let ss = 0;
    let cc = 0;
    let sc = 0;
    let ys = 0;
    let yc = 0;
    for (let i = 0; i < cents.length; i++) {
      const s = sine[i]!;
      const c = cosine[i]!;
      const y = cents[i]!;
      ss += s * s;
      cc += c * c;
      sc += s * c;
      ys += y * s;
      yc += y * c;
    }
    const d = ss * cc - sc * sc;
    if (d <= 0) continue;
    const a = (cc * ys - sc * yc) / d;
    const b = (ss * yc - sc * ys) / d;
    const fit = (a * ys + b * yc) / total;
    if (fit > best.fit) best = { hz: tenths / 10, depth: 2 * Math.hypot(a, b), fit };
  }
  if (best.hz < 3 || best.hz > 9 || best.depth < DEPTH_FLOOR_CENTS || best.fit < MIN_FIT) return null;
  return { ...best, periodMs: 1000 / best.hz };
}
