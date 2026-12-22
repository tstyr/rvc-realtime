import type { Wave } from "./wav";

export interface Spectrogram {
  rate: number;
  fft: number;
  hop: number;
  window: number;
  frames: number;
  bins: number;
  dbfs: Float32Array;
}

export interface SpectrumSummary {
  hzPerBin: number;
  average: Float32Array;
  envelope: Float32Array;
  highBandPercent: number | null;
  quietFrameDbfs: number | null;
  frames: number;
}

export type AcousticProfile = "speech" | "singing";

export interface PitchTrack {
  hop_ms: number;
  window_ms: number;
  max_f0_hz: number;
  f0_hz: Float32Array;
  formants_hz: Float32Array;
  formants_prominence_db: Float32Array;
}

function level(amplitude: number): number {
  return 20 * Math.log10(Math.max(amplitude, 1e-6));
}

export function waveformLevels(wave: Wave) {
  let square = 0;
  let peak = 0;
  let clipped = 0;
  for (const sample of wave.samples) {
    const amplitude = Math.abs(sample);
    peak = Math.max(peak, amplitude);
    square += sample * sample;
    if (amplitude >= 1) clipped++;
  }
  return {
    rms_dbfs: level(Math.sqrt(square / wave.samples.length)),
    peak_dbfs: level(peak),
    clipped_frames: clipped,
  };
}

export function spectrogram(wave: Wave): Spectrogram {
  const { rate, samples } = wave;
  const hop = Math.round(rate * 0.01);
  const window = Math.round(rate * 0.025);
  const fft = 2 ** Math.ceil(Math.log2(window));
  const frames = Math.max(0, 1 + Math.floor((samples.length - window) / hop));
  const bins = fft / 2 + 1;
  const real = new Float64Array(fft);
  const imag = new Float64Array(fft);
  const dbfs = new Float32Array(frames * bins);
  const weights = Float64Array.from(
    { length: window },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (window - 1)),
  );
  const coherentGain = weights.reduce((sum, w) => sum + w, 0);
  const bits = Math.log2(fft);
  const reverse = Uint16Array.from({ length: fft }, (_, index) => {
    let reversed = 0;
    for (let i = 0; i < bits; i++) {
      reversed = (reversed << 1) | (index & 1);
      index >>= 1;
    }
    return reversed;
  });
  const cos = Float64Array.from({ length: fft / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / fft));
  const sin = Float64Array.from({ length: fft / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / fft));
  for (let frame = 0; frame < frames; frame++) {
    real.fill(0);
    imag.fill(0);
    for (let i = 0; i < window; i++) real[reverse[i]!] = samples[frame * hop + i]! * weights[i]!;
    for (let width = 2; width <= fft; width *= 2) {
      const half = width / 2;
      const step = fft / width;
      for (let start = 0; start < fft; start += width) {
        for (let j = 0; j < half; j++) {
          const a = start + j;
          const b = a + half;
          const c = cos[j * step]!;
          const s = sin[j * step]!;
          const r = real[b]! * c - imag[b]! * s;
          const i = real[b]! * s + imag[b]! * c;
          real[b] = real[a]! - r;
          imag[b] = imag[a]! - i;
          real[a] = real[a]! + r;
          imag[a] = imag[a]! + i;
        }
      }
    }
    for (let bin = 0; bin < bins; bin++) {
      const scale = bin === 0 || bin === fft / 2 ? 1 : 2;
      dbfs[frame * bins + bin] = level((scale * Math.hypot(real[bin]!, imag[bin]!)) / coherentGain);
    }
  }
  return { rate, fft, hop, window, frames, bins, dbfs };
}

export function spectrumSummary(wave: Wave): SpectrumSummary {
  const view = spectrogram(wave);
  const { rate, fft, hop, window, frames, bins, dbfs } = view;
  const hzPerBin = rate / fft;
  const power = new Float64Array(bins);
  const quiet = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let square = 0;
    for (let i = 0; i < window; i++) square += wave.samples[frame * hop + i]! ** 2;
    quiet[frame] = level(Math.sqrt(square / window));
    for (let bin = 0; bin < bins; bin++) {
      const db = dbfs[frame * bins + bin]!;
      if (db > -120) power[bin]! += 10 ** (db / 10);
    }
  }
  quiet.sort();
  const cumulative = new Float64Array(bins + 1);
  let total = 0;
  let high = 0;
  for (let bin = 0; bin < bins; bin++) {
    power[bin]! /= Math.max(frames, 1);
    cumulative[bin + 1] = cumulative[bin]! + power[bin]!;
    // Endpoint bins have no mirrored component and use a different amplitude scale.
    const energy = power[bin]! * (bin === 0 || bin === bins - 1 ? 2 : 1);
    total += energy;
    if (hzPerBin * bin >= 4000) high += energy;
  }
  const smooth = 2 ** (1 / 6);
  const average = Float32Array.from(power, (p) => level(Math.sqrt(p)));
  const envelope = Float32Array.from(power, (_, bin) => {
    const low = Math.floor(bin / smooth);
    const high = Math.min(bins - 1, Math.ceil(bin * smooth));
    return level(Math.sqrt(Math.max(0, cumulative[high + 1]! - cumulative[low]!) / (high - low + 1)));
  });
  return {
    hzPerBin,
    average,
    envelope,
    highBandPercent: rate > 8000 && total > 1e-8 ? (100 * high) / total : null,
    quietFrameDbfs: quiet[Math.floor(0.1 * (frames - 1))] ?? null,
    frames,
  };
}

function pitchAt(
  samples: Float32Array,
  start: number,
  window: number,
  rate: number,
  difference: Float64Array,
  maxF0: number,
): number {
  const lastLag = difference.length - 1;
  const comparisons = window - lastLag;
  let energy = 0;
  for (let i = 0; i < window; i++) energy += samples[start + i]! ** 2;
  if (energy / window < 1e-5) return 0;
  let cumulative = 0;
  for (let lag = 1; lag <= lastLag; lag++) {
    let d = 0;
    for (let i = 0; i < comparisons; i++) d += (samples[start + i]! - samples[start + i + lag]!) ** 2;
    cumulative += d;
    difference[lag] = cumulative > 0 ? (d * lag) / cumulative : 1;
  }
  const firstLag = Math.ceil(rate / maxF0);
  for (let lag = firstLag; lag < lastLag; lag++) {
    if (difference[lag]! > 0.18) continue;
    while (lag < lastLag && difference[lag + 1]! < difference[lag]!) lag++;
    const y = difference[lag]!;
    const a = difference[lag - 1]!;
    const b = difference[lag + 1] ?? y;
    const denominator = 2 * (a - 2 * y + b);
    const correction = denominator > 0 ? Math.max(-0.5, Math.min(0.5, (a - b) / denominator)) : 0;
    return rate / (lag + correction);
  }
  return 0;
}

export function pitchTrack(
  wave: Wave,
  includeFormants = true,
  profile: AcousticProfile = "speech",
): PitchTrack {
  const { rate, samples } = wave;
  const hop = Math.round(rate * 0.01);
  const window = Math.round(rate * (profile === "singing" ? 0.05 : 0.035));
  const max_f0_hz = profile === "singing" ? 700 : 500;
  const frames = 1 + Math.floor((samples.length - window) / hop);
  const f0_hz = new Float32Array(frames);
  const formants_hz = new Float32Array(includeFormants ? frames * 3 : 0);
  const formants_prominence_db = new Float32Array(formants_hz.length);
  const difference = new Float64Array(Math.floor(rate / 60) + 1);
  const order = Math.round(rate / 1000) + 2;
  const spectrumBins = Math.floor(Math.min(4500, rate * 0.47) / 25) + 1;
  const cos = Float64Array.from({ length: spectrumBins * order }, (_, i) => {
    return Math.cos((2 * Math.PI * 25 * Math.floor(i / order) * ((i % order) + 1)) / rate);
  });
  const sin = Float64Array.from({ length: spectrumBins * order }, (_, i) => {
    return Math.sin((2 * Math.PI * 25 * Math.floor(i / order) * ((i % order) + 1)) / rate);
  });
  const weights = Float64Array.from(
    { length: window },
    (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (window - 1)),
  );
  const windowed = new Float64Array(window);
  const ac = new Float64Array(order + 1);
  const coefficients = new Float64Array(order + 1);
  const previous = new Float64Array(order + 1);
  const envelope = new Float64Array(spectrumBins);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * hop;
    const pitch = pitchAt(samples, start, window, rate, difference, max_f0_hz);
    f0_hz[frame] = pitch;
    // Sparse harmonics and unvoiced frames make this LPC estimate unreliable.
    if (!includeFormants || pitch === 0 || pitch > 330) continue;
    for (let i = 0; i < window; i++)
      windowed[i] = (samples[start + i]! - 0.97 * (samples[start + i - 1] ?? 0)) * weights[i]!;
    for (let lag = 0; lag <= order; lag++) {
      let sum = 0;
      for (let i = lag; i < window; i++) sum += windowed[i]! * windowed[i - lag]!;
      ac[lag] = sum;
    }
    coefficients.fill(0);
    coefficients[0] = 1;
    let residual = ac[0]!;
    for (let k = 1; k <= order && residual > 1e-9; k++) {
      let reflection = -ac[k]!;
      for (let j = 1; j < k; j++) reflection -= coefficients[j]! * ac[k - j]!;
      reflection /= residual;
      if (Math.abs(reflection) >= 1) {
        residual = 0;
        break;
      }
      previous.set(coefficients);
      for (let j = 1; j < k; j++) coefficients[j] = previous[j]! + reflection * previous[k - j]!;
      coefficients[k] = reflection;
      residual *= 1 - reflection * reflection;
    }
    if (residual <= 1e-9) continue;
    for (let bin = 0; bin < spectrumBins; bin++) {
      let r = 1;
      let i = 0;
      for (let n = 0; n < order; n++) {
        r += coefficients[n + 1]! * cos[bin * order + n]!;
        i += coefficients[n + 1]! * sin[bin * order + n]!;
      }
      envelope[bin] = -level(Math.hypot(r, i));
    }
    let count = 0;
    let last = -10;
    for (let bin = 8; bin < spectrumBins - 3 && count < 3; bin++) {
      const peak = envelope[bin]!;
      if (bin - last < 6 || peak <= envelope[bin - 1]! || peak < envelope[bin + 1]!) continue;
      const prominence = peak - Math.min(envelope[bin - 3]!, envelope[bin + 3]!);
      if (prominence < 0.6) continue;
      const offset = frame * 3 + count++;
      formants_hz[offset] = bin * 25;
      formants_prominence_db[offset] = prominence;
      last = bin;
    }
  }
  return {
    hop_ms: (1000 * hop) / rate,
    window_ms: (1000 * window) / rate,
    max_f0_hz,
    f0_hz,
    formants_hz,
    formants_prominence_db,
  };
}
