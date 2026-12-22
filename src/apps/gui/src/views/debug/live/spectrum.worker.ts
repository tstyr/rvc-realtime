import { spectrogram } from "../acoustics/analysis";
import type { Wave } from "../acoustics/wav";
import { parsePcm } from "./protocol";

function analyze(wave: Wave | null) {
  if (!wave) return null;
  const result = spectrogram(wave);
  return result.frames
    ? { rate: result.rate, fft: result.fft, db: result.dbfs.subarray(0, result.bins) }
    : null;
}

self.onmessage = (message: MessageEvent<ArrayBuffer>) => {
  const frame = parsePcm(message.data);
  self.postMessage(
    frame && {
      epoch: frame.epoch,
      block: frame.block,
      elapsed_ms: frame.elapsed_ms,
      pair: { input: analyze(frame.input), output: analyze(frame.output) },
    },
  );
};
