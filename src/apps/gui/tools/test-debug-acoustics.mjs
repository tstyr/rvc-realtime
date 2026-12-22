import assert from "node:assert/strict";
import test from "node:test";
import { pitchTrack, spectrogram, waveformLevels } from "../src/views/debug/acoustics/analysis.ts";
import { decodeWave, downsample } from "../src/views/debug/acoustics/wav.ts";

function tone(rate, hz, seconds, amplitude = 1) {
  return {
    rate,
    samples: Float32Array.from(
      { length: Math.round(rate * seconds) },
      (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate),
    ),
  };
}

function pcm16(wave) {
  const bytes = new ArrayBuffer(44 + 2 * wave.samples.length);
  const b = new DataView(bytes);
  b.setUint32(0, 0x52494646);
  b.setUint32(4, bytes.byteLength - 8, true);
  b.setUint32(8, 0x57415645);
  b.setUint32(12, 0x666d7420);
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, wave.rate, true);
  b.setUint32(28, wave.rate * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  b.setUint32(36, 0x64617461);
  b.setUint32(40, wave.samples.length * 2, true);
  for (let i = 0; i < wave.samples.length; i++)
    b.setInt16(44 + 2 * i, Math.round(wave.samples[i] * 32767), true);
  return bytes;
}

test("reads PCM16 and rejects truncated or inconsistent RIFF data", () => {
  const wav = pcm16(tone(16000, 1000, 0.2, 0.5));
  const decoded = decodeWave(wav);
  assert.equal(decoded.rate, 16000);
  assert.equal(decoded.samples.length, 3200);
  assert(Math.abs(decoded.samples[4] - 0.5) < 0.0001);
  assert.throws(() => decodeWave(wav.slice(0, -8)), /Truncated/);
  const invalid = wav.slice(0);
  new DataView(invalid).setUint16(32, 1, true);
  assert.throws(() => decodeWave(invalid), /Unsupported WAV/);
});

test("STFT peak is at the measured frequency and the scale is fixed in dBFS", () => {
  const result = spectrogram(tone(16000, 1000, 0.4, 0.5));
  const row = result.dbfs.subarray(result.bins * 4, result.bins * 5);
  const maximum = Math.max(...row);
  const bin = row.indexOf(maximum);
  assert.equal((bin * result.rate) / result.fft, 1000);
  assert(Math.abs(maximum - 20 * Math.log10(0.5)) < 0.05);
  assert.equal(result.hop, 160);
  assert.equal(result.window, 400);
});

test("analysis downsampling keeps the passband and attenuates above-Nyquist audio", () => {
  const pass = downsample(tone(48000, 1000, 0.6, 0.5), 16000);
  const blocked = downsample(tone(48000, 13000, 0.6, 0.5), 16000);
  assert.equal(pass.samples.length, 9600);
  assert(Math.abs(waveformLevels(pass).rms_dbfs + 9.03) < 0.1);
  assert(waveformLevels(blocked).rms_dbfs < -40);
});

test("the independent pitch estimate follows a tone and leaves silence unvoiced", () => {
  const voiced = pitchTrack(tone(12000, 173.5, 0.3, 0.5));
  const valid = Array.from(voiced.f0_hz).filter((hz) => hz > 0);
  assert.equal(valid.length, voiced.f0_hz.length);
  assert(valid.every((hz) => Math.abs(hz - 173.5) < 0.5));
  const silent = pitchTrack({ rate: 12000, samples: new Float32Array(3600) });
  assert(silent.f0_hz.every((hz) => hz === 0));
  assert(silent.formants_hz.every((hz) => hz === 0));
});

test("LPC peaks follow the resonances of a deterministic synthetic vowel", () => {
  const rate = 12000;
  const resonances = [
    [500, 60],
    [1530, 85],
    [2430, 100],
  ];
  const samples = Float32Array.from({ length: rate / 2 }, (_, i) => (i % 100 === 0 ? 1 : 0));
  for (const [hz, bandwidth] of resonances) {
    const radius = Math.exp((-Math.PI * bandwidth) / rate);
    const factor = 2 * radius * Math.cos((2 * Math.PI * hz) / rate);
    let previous = 0;
    let older = 0;
    for (let i = 0; i < samples.length; i++) {
      const value = samples[i] + factor * previous - radius ** 2 * older;
      older = previous;
      previous = value;
      samples[i] = value;
    }
  }
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 1);
  for (let i = 0; i < samples.length; i++) samples[i] *= 0.8 / peak;
  const analysis = pitchTrack({ rate, samples });
  assert(Math.abs(analysis.f0_hz[12] - 120) < 0.5);
  const formants = analysis.formants_hz.slice(12 * 3, 13 * 3);
  formants.forEach((value, index) => assert(Math.abs(value - resonances[index][0]) < 75));
});
