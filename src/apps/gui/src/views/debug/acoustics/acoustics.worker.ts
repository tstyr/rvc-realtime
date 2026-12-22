/// <reference lib="webworker" />
import { pitchTrack, spectrogram, spectrumSummary, waveformLevels } from "./analysis";
import { waveRoles, type AcousticResult, type AnalysisReply, type AnalysisRequest } from "./protocol";
import { decodeWave, downsample } from "./wav";

const worker = self as unknown as DedicatedWorkerGlobalScope;
worker.onmessage = ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    const waves = data.inputs.map(({ role, bytes }) => ({ role, wave: decodeWave(bytes) }));
    if (waves.length < 1 || waves.length > waveRoles.length) throw new Error("Select one to three WAV files");
    const commonRate = Math.min(
      data.mode === "formants" ? 12_000 : 24_000,
      ...waves.map(({ wave }) => wave.rate),
    );
    const transfer: Transferable[] = [];
    const outputs = waves.map(({ role, wave }): AcousticResult => {
      const range = data.range;
      if (
        range &&
        (!Number.isFinite(range.start) ||
          !Number.isFinite(range.end) ||
          range.start < 0 ||
          range.end - range.start < 0.05 - 1e-9 ||
          range.end > wave.samples.length / wave.rate + 1e-9)
      ) {
        throw new Error("The analysis range must fit within all WAVs and be at least 50 ms");
      }
      const selected = range
        ? {
            ...wave,
            samples: wave.samples.subarray(
              Math.round(range.start * wave.rate),
              Math.round(range.end * wave.rate),
            ),
          }
        : wave;
      const source = downsample(selected, commonRate);
      const result = {
        role,
        sourceRate: wave.rate,
        duration: selected.samples.length / selected.rate,
        levels: waveformLevels(selected),
      };
      if (range) {
        const summary = spectrumSummary(source);
        transfer.push(summary.average.buffer as ArrayBuffer, summary.envelope.buffer as ArrayBuffer);
        return { ...result, spectrumSummary: summary };
      }
      if (data.mode === "spectrogram") {
        const spectrum = spectrogram(source);
        transfer.push(spectrum.dbfs.buffer as ArrayBuffer);
        return { ...result, spectrum };
      }
      const pitch = pitchTrack(source, true, data.profile);
      transfer.push(
        pitch.f0_hz.buffer as ArrayBuffer,
        pitch.formants_hz.buffer as ArrayBuffer,
        pitch.formants_prominence_db.buffer as ArrayBuffer,
      );
      return { ...result, pitch };
    });
    const reply: AnalysisReply = { type: "analysis", outputs };
    worker.postMessage(reply, transfer);
  } catch (error) {
    const reply: AnalysisReply = {
      type: "error",
      detail: error instanceof Error ? error.message : "WAV analysis failed",
    };
    worker.postMessage(reply);
  }
};
