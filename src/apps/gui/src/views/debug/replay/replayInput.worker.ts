/// <reference lib="webworker" />
import { decodeWave, downsample, MAX_WAV_BYTES, replaySampleRate } from "../acoustics/wav";

const worker = self as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    if (file.size > MAX_WAV_BYTES) throw new Error("WAV data limit");
    const wave = decodeWave(await file.arrayBuffer());
    const rate = replaySampleRate(wave.rate);
    const { samples } = downsample(wave, rate);
    const pcm = new ArrayBuffer(4 * samples.length);
    const view = new DataView(pcm);
    for (const [i, sample] of samples.entries()) {
      view.setFloat32(i * 4, Math.max(-1, Math.min(1, sample)), true);
    }
    worker.postMessage({ rate, pcm }, [pcm]);
  } catch {
    worker.postMessage({ error: "wave" });
  }
};
