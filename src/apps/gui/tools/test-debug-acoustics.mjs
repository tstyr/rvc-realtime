import assert from "node:assert/strict";
import test from "node:test";
import {
  alignedOutput,
  captureTracks,
  decodePitchCapture,
  estimateAlignment,
  pitchError,
} from "../src/views/debug/acoustics/alignment.ts";
import {
  pitchTrack,
  spectrogram,
  spectrumSummary,
  waveformLevels,
} from "../src/views/debug/acoustics/analysis.ts";
import { decodeWave, downsample } from "../src/views/debug/acoustics/wav.ts";
import { estimateVibrato, vibratoSpan } from "../src/views/debug/acoustics/vibrato.ts";

function vibratoPitch(base, hz, depth, phase = 0) {
  return Float32Array.from({ length: 210 }, (_, i) => {
    const modulation = 0.5 * depth * Math.sin((2 * Math.PI * hz * i) / 100 + phase);
    return base * 2 ** ((i * 0.45 + modulation) / 1200);
  });
}

test("compares vibrato in the same voiced interval despite pitch and linear drift", () => {
  const input = vibratoPitch(185, 5.4, 90);
  const output = vibratoPitch(370, 6.2, 138, 1);
  output.fill(0, 0, 40);
  input.fill(NaN, 151);
  const span = vibratoSpan(input, output, 90, 10);
  assert.deepEqual(span, [40, 151]);
  for (const [values, hz, depth] of [
    [input, 5.4, 90],
    [output, 6.2, 138],
  ]) {
    const measured = estimateVibrato(values.subarray(...span), 10);
    assert.equal(measured.hz, hz);
    assert(Math.abs(measured.depth - depth) < 0.02);
    assert(Math.abs(measured.periodMs - 1000 / hz) < 0.1);
    assert(measured.fit > 0.999);
  }
});

test("does not estimate vibrato from silence, short gaps, weak or nonperiodic modulation", () => {
  const glide = vibratoPitch(185, 5, 0);
  assert.equal(estimateVibrato(glide, 10), null);
  assert.equal(estimateVibrato(vibratoPitch(185, 5, 10), 10), null);
  assert.equal(estimateVibrato(vibratoPitch(185, 2.6, 100), 10), null);
  assert.equal(estimateVibrato(vibratoPitch(185, 9.4, 100), 10), null);
  const changing = vibratoPitch(185, 5, 80);
  changing.set(vibratoPitch(185, 8, 80).subarray(0, 105), 105);
  assert.equal(estimateVibrato(changing, 10), null);
  const broken = Float32Array.from(glide, (f0, i) => (i % 60 < 55 ? f0 : 0));
  assert.equal(vibratoSpan(glide, broken, 105, 10), null);
  assert.equal(estimateVibrato(broken, 10), null);
});

function tone(rate, hz, seconds, amplitude = 1) {
  return {
    rate,
    samples: Float32Array.from(
      { length: Math.round(rate * seconds) },
      (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate),
    ),
  };
}

test("spectral summary separates low and high tones on the common band", () => {
  const low = tone(24000, 750, 0.5, 0.3);
  const high = tone(24000, 5250, 0.5, 0.3);
  const combined = { ...low, samples: Float32Array.from(low.samples, (value, i) => value + high.samples[i]) };
  const lo = spectrumSummary(low);
  const hi = spectrumSummary(high);
  const mixed = spectrumSummary(combined);
  assert(lo.highBandPercent < 0.001);
  assert(hi.highBandPercent > 99.99);
  assert(Math.abs(mixed.highBandPercent - 50) < 0.02);
  assert(Math.abs(lo.quietFrameDbfs - 20 * Math.log10(0.3 / Math.sqrt(2))) < 0.05);
  const peak = Math.round(750 / lo.hzPerBin);
  assert(lo.average[peak] > -11 && lo.average[peak] < -10);
  assert(lo.envelope[peak] < lo.average[peak]);
});

test("spectral summary leaves high-band energy missing for silence or a low common rate", () => {
  const silence = { rate: 24000, samples: new Float32Array(2400) };
  const summary = spectrumSummary(silence);
  assert.equal(summary.highBandPercent, null);
  assert.equal(summary.quietFrameDbfs, -120);
  assert.equal(spectrumSummary(tone(8000, 1500, 0.4, 0.4)).highBandPercent, null);
  assert.equal(spectrumSummary(tone(16000, 1500, 0.002, 0.4)).frames, 0);
});

function modulatedTone(rate, hz, delay, events, gain = 0.5) {
  return {
    rate,
    samples: Float32Array.from({ length: rate * 4 }, (_, i) => {
      const time = i / rate - delay;
      const energy = events.reduce(
        (sum, [center, width]) => sum + Math.max(0, 1 - Math.abs(time - center) / width) ** 2,
        0,
      );
      return gain * energy * Math.sin(2 * Math.PI * hz * time);
    }),
  };
}

test("level envelope alignment follows delays in either direction across pitch, gain, and rate changes", () => {
  const events = [
    [0.62, 0.11],
    [1.04, 0.21],
    [1.59, 0.13],
    [2.26, 0.24],
    [3, 0.19],
  ];
  const input = modulatedTone(16000, 170, 0, events);
  for (const delay of [0.23, -0.13]) {
    const output = modulatedTone(48000, 340, delay, events, 0.3);
    const alignment = estimateAlignment(input, output);
    assert.equal(alignment.reliable, true);
    assert(Math.abs(alignment.lagMs - 1000 * delay) <= 10);
    assert(alignment.correlation > 0.9);
  }
});

test("constant tones, repeatable ambiguous peaks, and search bounds are not accepted as alignment", () => {
  assert.equal(estimateAlignment(tone(16000, 100, 4), tone(16000, 120, 4)), null);
  const events = Array.from({ length: 15 }, (_, i) => [0.12 + 0.25 * i, 0.055]);
  const a = modulatedTone(16000, 150, 0, events);
  const b = modulatedTone(16000, 300, 0.2, events);
  assert.equal(estimateAlignment(a, b).reliable, false);
  const irregular = [
    [0.44, 0.11],
    [0.92, 0.21],
    [1.4, 0.08],
    [2.1, 0.24],
    [2.76, 0.2],
  ];
  assert.equal(
    estimateAlignment(modulatedTone(16000, 150, 0, irregular), modulatedTone(16000, 300, 1, irregular))
      .reliable,
    false,
  );
});

function pitchFixture() {
  return {
    schema_version: 1,
    context: { settings: { model: { pitch_shift: 12 } } },
    samples: [
      {
        type: "sample",
        session_id: 2,
        snapshot: {
          channel: "pitch",
          block_id: 1,
          pitch: {
            sample_rate: 16000,
            hop_samples: 160,
            chunk: 1,
            rmvpe_first_sample: -160,
            conditioning_first_sample: 0,
            synth_tail_first_sample: 160,
            frames: [
              [170, 340, 72],
              [180, 360, 74],
              [190, 380, 77],
            ],
          },
        },
      },
      {
        type: "sample",
        session_id: 2,
        snapshot: {
          channel: "pitch",
          block_id: 2,
          pitch: {
            sample_rate: 16000,
            hop_samples: 160,
            chunk: 2,
            rmvpe_first_sample: 160,
            conditioning_first_sample: 160,
            synth_tail_first_sample: 640,
            frames: [
              [200, 400, 80],
              [210, 420, 83],
            ],
          },
        },
      },
    ],
  };
}

const traceBytes = (file) => new TextEncoder().encode(JSON.stringify(file)).buffer;

test("F0 JSON uses both sample positions, masks padding and gaps, and preserves the synthesis tail", () => {
  const trace = decodePitchCapture(traceBytes(pitchFixture()));
  const reference = { f0_hz: new Float32Array(5), window_ms: 0, hop_ms: 10 };
  const frames = captureTracks(trace, reference, 0);
  assert.equal(trace.shift, 12);
  assert.deepEqual(Array.from(frames.rmvpe), [180, 190, 210, NaN, NaN]);
  assert.deepEqual(Array.from(frames.conditioning), [340, 360, 380, NaN, NaN]);
  assert.deepEqual(Array.from(frames.coarse), [72, 74, 77, NaN, NaN]);
  assert.deepEqual(Array.from(captureTracks(trace, reference, 10).conditioning), [360, 380, NaN, NaN, NaN]);
});

test("rejects malformed F0 captures and mixed sessions", () => {
  for (const corrupt of [
    (f) => f.schema_version++,
    (f) => f.samples[1].session_id++,
    (f) => f.samples[1].snapshot.pitch.hop_samples++,
    (f) => {
      f.samples[0].snapshot.pitch.frames[0][2] = -1;
    },
    (f) => {
      f.context.settings.model.pitch_shift = "12";
    },
  ]) {
    const file = pitchFixture();
    corrupt(file);
    assert.throws(() => decodePitchCapture(traceBytes(file)));
  }
});

function replayPitchFixture() {
  return {
    schema_version: 1,
    kind: "replay_f0",
    sample_rate: 16000,
    hop_samples: 160,
    wave_sample_rate: 48000,
    input_frames: 1440,
    output_frames: 2440,
    latency_samples: 1000,
    pitch_shift: 12,
    captured_chunks: 5,
    frames: [
      [170, 340, 72],
      [0, 0, 1],
      [null, null, null],
    ],
  };
}

test("replay F0 uses its input time axis and preserves both missing and unvoiced data", () => {
  const trace = decodePitchCapture(traceBytes(replayPitchFixture()));
  const reference = { f0_hz: new Float32Array(4), window_ms: 0, hop_ms: 10 };
  const frames = captureTracks(trace, reference, 0);
  assert.equal(trace.shift, 12);
  assert.equal(trace.replay.latency_samples, 1000);
  assert.deepEqual(Array.from(frames.rmvpe), [170, 0, NaN, NaN]);
  assert.deepEqual(Array.from(frames.conditioning), [340, 0, NaN, NaN]);
  assert.deepEqual(Array.from(frames.coarse), [72, 1, NaN, NaN]);
});

test("rejects replay F0 files with invalid geometry or inconsistent missing pitch", () => {
  for (const corrupt of [
    (file) => file.output_frames++,
    (file) => file.input_frames++,
    (file) => (file.frames[2][2] = 1),
    (file) => (file.hop_samples = 320),
    (file) => (file.pitch_shift = 49),
  ]) {
    const file = replayPitchFixture();
    corrupt(file);
    assert.throws(() => decodePitchCapture(traceBytes(file)));
  }
});

test("the supported pitch shift may take synthesis conditioning beyond the input range", () => {
  const file = replayPitchFixture();
  file.pitch_shift = 48;
  file.frames[0] = [1500, 24000, 255];
  assert.equal(decodePitchCapture(traceBytes(file)).replay.frames[0][1], 24000);
});

test("F0 error excludes missing and unvoiced pitch values while tracking voicing and octave candidates", () => {
  const input = { f0_hz: Float32Array.of(200, 200, 0, 220, 0, 140), window_ms: 35, hop_ms: 10 };
  const output = { f0_hz: Float32Array.of(0, 400, 800, 0, 0, 280), window_ms: 35, hop_ms: 10 };
  const aligned = alignedOutput(input, output, 10);
  assert.deepEqual(Array.from(aligned), [400, 800, 0, 0, 280, NaN]);
  assert.deepEqual(pitchError(input.f0_hz, aligned, 12), {
    compared: 5,
    voiced: 2,
    voicingAgreement: 60,
    median: 600,
    p95: 1200,
    octaves: 1,
  });
});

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
  const strength = analysis.formants_prominence_db.slice(12 * 3, 13 * 3);
  assert(strength.every((value) => value >= 0.6));
});

test("singing profile tracks high F0 without displaying unsupported formants", () => {
  const rate = 12000;
  const samples = Float32Array.from(
    { length: rate / 2 },
    (_, i) => 0.25 * Math.sin((2 * Math.PI * 560 * i) / rate),
  );
  const analysis = pitchTrack({ rate, samples }, true, "singing");
  assert.equal(analysis.window_ms, 50);
  assert.equal(analysis.max_f0_hz, 700);
  assert(Math.abs(analysis.f0_hz[12] - 560) < 5);
  assert(analysis.formants_hz.every((value) => value === 0));
  assert(analysis.formants_prominence_db.every((value) => value === 0));
});
