import assert from "node:assert/strict";
import test from "node:test";
import {
  alignedPitch,
  appendBounded,
  feedsFor,
  noteFor,
  parsePcm,
  pitchValue,
} from "../src/views/debug/live/protocol.ts";
import { decodeSettings } from "../src/views/debug/live/settings.ts";

test("a workspace subscription shares the two pitch instruments", () => {
  assert.deepEqual(feedsFor(["pitch", "f0", "waveform", "pitch"]), ["pitch", "waveform"]);
  assert.deepEqual(feedsFor([]), []);
  assert.deepEqual(appendBounded([1, 2], [3, 4, 5], 3), [3, 4, 5]);
});

test("pitch distinguishes unvoiced, missing, and tuned notes", () => {
  assert.deepEqual(noteFor(440, 440), { name: "A4", cents: 0, midi: 69 });
  assert.equal(noteFor(880, 440).name, "A5");
  assert.equal(noteFor(432, 432).cents, 0);
  assert(Math.abs(noteFor(440 * 2 ** (27 / 1200), 440).cents - 27) < 1e-8);
  assert.equal(noteFor(0, 440), null);
  assert.equal(noteFor(null, 440), null);
  assert.equal(noteFor(Infinity, 440), null);
  assert.equal(pitchValue(-3), null);
  assert.equal(pitchValue(0), 0);
});

test("pitch frames use native lane origins and merge only identical positions", () => {
  const pitch = {
    chunk: 0,
    sample_rate: 16000,
    hop_samples: 160,
    rmvpe_first_sample: -160,
    conditioning_first_sample: 160,
    synth_tail_first_sample: 320,
    frames: [
      [1, 600, 1],
      [440, 660, 1],
      [0, 0, 1],
    ],
  };
  const next = {
    ...pitch,
    rmvpe_first_sample: 0,
    conditioning_first_sample: 320,
    frames: [
      [220, 880, 1],
      [null, 0, 1],
    ],
  };
  assert.deepEqual(alignedPitch([pitch, next], "raw", 0), [
    [0, 220],
    [0.01, null],
  ]);
  assert.deepEqual(alignedPitch([pitch, next], "conditioning", 0.015), [
    [0.02, 880],
    [0.03, 0],
  ]);
});

test("versioned settings restore known modules and repair invalid or corrupt entries", () => {
  assert.equal(
    decodeSettings("{{").presets.find((preset) => preset.name === "Full Debug").layout.enabled.length,
    8,
  );
  const layout = decodeSettings(
    JSON.stringify({
      version: 1,
      enabled: ["index", "__proto__", "index", "pitch"],
      presets: [],
      placements: { index: { x: -1350, y: 20, width: 601, height: 420 }, pitch: { x: 20 } },
      options: {
        index: { pinned: true, opacity: 0, hz: 100, compact: true },
        pitch: { a4: 432, source: "broken" },
      },
    }),
  );
  assert.deepEqual(layout.enabled, ["index", "pitch"]);
  assert.deepEqual(layout.placements, { index: { x: -1350, y: 20, width: 601, height: 420 } });
  assert.equal(layout.options.index.opacity, 0.35);
  assert.equal(layout.options.index.pinned, true);
  assert.equal(layout.options.index.hz, 15);
  assert.equal(layout.options.pitch.source, "raw");
  assert.equal(layout.options.pitch.a4, 432);
  assert.deepEqual(decodeSettings(JSON.stringify(layout)), layout);
  assert.deepEqual(decodeSettings('{"version":99,"enabled":["index"]}').enabled, []);
});

test("PCM envelope has a version, monotonic identity, bounded lengths and separate rates", () => {
  const bytes = new ArrayBuffer(50);
  const view = new DataView(bytes);
  view.setUint32(0, 0x52565331);
  view.setBigUint64(4, 2n, true);
  view.setBigUint64(12, 13n, true);
  view.setBigUint64(20, 420n, true);
  [48000, 2, 44100, 1].forEach((x, i) => view.setUint32(28 + i * 4, x, true));
  [16384, 32767, -32767].forEach((x, i) => view.setInt16(44 + i * 2, x, true));
  const frame = parsePcm(bytes);
  assert.equal(frame.epoch, 2);
  assert.equal(frame.block, 13);
  assert.equal(frame.elapsed_ms, 420);
  assert.equal(frame.input.rate, 48000);
  assert.equal(frame.output.rate, 44100);
  assert.equal(frame.output.samples[0], -1);
  assert.equal(parsePcm(bytes.slice(0, 48)), null);
  view.setUint32(32, 4801, true);
  assert.equal(parsePcm(bytes), null);
});
