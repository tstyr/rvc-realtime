/// <reference lib="webworker" />
import { decodePitchCapture, estimateAlignment, MAX_TRACE_BYTES } from "./alignment";
import { pitchTrack } from "./analysis";
import type { PitchPairReply, PitchPairRequest } from "./pitchPair";
import { decodeWave, downsample, MAX_WAV_BYTES } from "./wav";

const worker = self as unknown as DedicatedWorkerGlobalScope;

worker.onmessage = async ({ data }: MessageEvent<PitchPairRequest>) => {
  let error: "wave" | "trace" = "trace";
  try {
    if (data.trace && data.trace.size > MAX_TRACE_BYTES) throw new Error("F0 capture history limit");
    const capture = data.trace ? decodePitchCapture(await data.trace.arrayBuffer()) : null;
    error = "wave";
    if (data.input.size > MAX_WAV_BYTES || data.output.size > MAX_WAV_BYTES)
      throw new Error("WAV data limit");
    const input = decodeWave(await data.input.arrayBuffer());
    const output = decodeWave(await data.output.arrayBuffer());
    const rate = Math.min(12_000, input.rate, output.rate);
    const before = pitchTrack(downsample(input, rate), false);
    const after = pitchTrack(downsample(output, rate), false);
    const reply: PitchPairReply = {
      result: {
        input: before,
        output: after,
        inputSeconds: input.samples.length / input.rate,
        outputSeconds: output.samples.length / output.rate,
        alignment: estimateAlignment(input, output),
        capture,
      },
    };
    worker.postMessage(reply, [before.f0_hz.buffer as ArrayBuffer, after.f0_hz.buffer as ArrayBuffer]);
  } catch {
    worker.postMessage({ error } satisfies PitchPairReply);
  }
};
