import type { ReplayManifest } from "../../../api/debug";
import { waveformLevels } from "../acoustics/analysis";
import { decodeWave, MAX_WAV_SECONDS } from "../acoustics/wav";

export type ReplayWave = { wav: Blob; manifest: ReplayManifest };

/** 変換の遅延分を先頭から除いた WAV。入力と同じ時刻で並べるときに使う。 */
export async function alignedReplayWave({ wav, manifest }: ReplayWave) {
  const header = new DataView(await wav.slice(0, 56).arrayBuffer());
  const data = wav.slice(56 + 4 * manifest.latency_samples);
  header.setUint32(4, 48 + data.size, true);
  header.setUint32(44, data.size / 4, true);
  header.setUint32(52, data.size, true);
  return new File([header.buffer, data], "rvc-aligned-output.wav", { type: "audio/wav" });
}

async function outputRms({ wav, manifest }: ReplayWave) {
  const wave = decodeWave(await wav.arrayBuffer(), MAX_WAV_SECONDS + 1);
  return waveformLevels({ ...wave, samples: wave.samples.subarray(manifest.latency_samples) }).rms_dbfs;
}

/** 大きい方を下げて RMS をそろえる再生音量。どちらかがほぼ無音なら null。 */
export async function matchedVolumes(a: ReplayWave, b: ReplayWave): Promise<[number, number] | null> {
  const [first, second] = await Promise.all([outputRms(a), outputRms(b)]);
  if (!Number.isFinite(first) || !Number.isFinite(second) || Math.min(first, second) < -80) return null;
  const target = Math.min(first, second);
  return [10 ** ((target - first) / 20), 10 ** ((target - second) / 20)];
}
