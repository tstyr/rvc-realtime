/// <reference lib="webworker" />
import { pitchTrack, spectrogram, waveformLevels } from "./analysis";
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
      const source = downsample(wave, commonRate);
      const result = {
        role,
        sourceRate: wave.rate,
        duration: wave.samples.length / wave.rate,
        levels: waveformLevels(wave),
      };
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
