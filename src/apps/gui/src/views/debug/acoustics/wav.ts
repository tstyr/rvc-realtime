export const MAX_WAV_BYTES = 24 * 1024 * 1024;
export const MAX_WAV_SECONDS = 30;

export interface Wave {
  rate: number;
  samples: Float32Array;
}

export function replaySampleRate(rate: number) {
  return Math.floor(rate / 100) * 100;
}

export function decodeWave(bytes: ArrayBuffer, maxSeconds = MAX_WAV_SECONDS): Wave {
  if (bytes.byteLength < 44 || bytes.byteLength > MAX_WAV_BYTES) {
    throw new Error("WAV file size is outside the supported range");
  }
  const view = new DataView(bytes);
  const tag = (offset: number) => view.getUint32(offset);
  if (tag(0) !== 0x52494646 || tag(8) !== 0x57415645) throw new Error("Expected RIFF WAVE");
  const end = view.getUint32(4, true) + 8;
  if (end < 44 || end > bytes.byteLength) throw new Error("Truncated RIFF WAVE");

  let format = 0;
  let channels = 0;
  let rate = 0;
  let alignment = 0;
  let bits = 0;
  let dataOffset = 0;
  let dataLength = 0;
  let hasFormat = false;
  for (let offset = 12; offset + 8 <= end;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > end) throw new Error("Truncated WAV chunk");
    if (id === 0x666d7420) {
      if (hasFormat || size < 16) throw new Error("Invalid WAV format chunk");
      hasFormat = true;
      format = view.getUint16(start, true);
      channels = view.getUint16(start + 2, true);
      rate = view.getUint32(start + 4, true);
      alignment = view.getUint16(start + 12, true);
      bits = view.getUint16(start + 14, true);
      if (format === 0xfffe) {
        if (size < 40 || view.getUint16(start + 16, true) < 22)
          throw new Error("Invalid extended WAV format");
        // PCM and IEEE float share the tail of their Windows subtype GUID.
        if (
          view.getUint32(start + 28) !== 0x00001000 ||
          view.getUint32(start + 32) !== 0x800000aa ||
          view.getUint32(start + 36) !== 0x00389b71 ||
          view.getUint16(start + 18, true) !== bits
        ) {
          throw new Error("Unsupported extended WAV subtype or valid bit depth");
        }
        format = view.getUint32(start + 24, true);
      }
    } else if (id === 0x64617461) {
      if (dataOffset !== 0) throw new Error("WAV has multiple data chunks");
      dataOffset = start;
      dataLength = size;
    }
    offset = next;
  }

  const sampleBytes = bits / 8;
  if (
    !hasFormat ||
    dataOffset === 0 ||
    dataLength === 0 ||
    !((format === 1 && [16, 24, 32].includes(bits)) || (format === 3 && bits === 32)) ||
    (channels !== 1 && channels !== 2) ||
    rate < 8000 ||
    rate > 192000 ||
    alignment !== sampleBytes * channels ||
    dataLength % alignment !== 0
  ) {
    throw new Error("Unsupported WAV encoding, sample rate, or channel count");
  }
  const frames = dataLength / alignment;
  if (frames / rate > maxSeconds || frames < rate * 0.05) throw new Error("Unsupported WAV duration");

  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) {
      const position = dataOffset + i * alignment + channel * sampleBytes;
      let value: number;
      if (format === 3) value = view.getFloat32(position, true);
      else if (bits === 16) value = view.getInt16(position, true) / 32768;
      else if (bits === 32) value = view.getInt32(position, true) / 2147483648;
      else {
        const packed =
          (view.getUint8(position + 2) << 24) |
          (view.getUint8(position + 1) << 16) |
          (view.getUint8(position) << 8);
        value = packed / 2147483648;
      }
      if (!Number.isFinite(value)) throw new Error("Non-finite WAV sample");
      sum += value;
    }
    samples[i] = sum / channels;
  }
  return { rate, samples };
}

/** Fractional, windowed-sinc decimation. The caller chooses a common rate without upsampling. */
export function downsample(wave: Wave, rate: number): Wave {
  if (rate === wave.rate) return wave;
  if (rate > wave.rate) throw new Error("Expected a common sample rate no higher than the source");
  const stride = wave.rate / rate;
  const phases = 128;
  const taps = 64;
  const cutoff = (0.94 * rate) / wave.rate;
  const coefficients = new Float64Array(phases * taps);
  for (let phase = 0; phase < phases; phase++) {
    let total = 0;
    for (let j = 0; j < taps; j++) {
      const distance = j - taps / 2 + 1 - phase / phases;
      const x = Math.PI * distance * cutoff;
      const window = 0.5 + 0.5 * Math.cos((2 * Math.PI * distance) / taps);
      const c = window * cutoff * (Math.abs(x) < 1e-8 ? 1 : Math.sin(x) / x);
      coefficients[phase * taps + j] = c;
      total += c;
    }
    for (let j = 0; j < taps; j++) coefficients[phase * taps + j] = coefficients[phase * taps + j]! / total;
  }
  const samples = new Float32Array(Math.floor(wave.samples.length / stride));
  for (let i = 0; i < samples.length; i++) {
    const time = i * stride;
    const base = Math.floor(time);
    const first = base - taps / 2 + 1;
    const phase = Math.floor((time - base) * phases);
    let sum = 0;
    for (let j = 0; j < taps; j++) {
      sum += (wave.samples[first + j] ?? 0) * coefficients[phase * taps + j]!;
    }
    samples[i] = sum;
  }
  return { rate, samples };
}
