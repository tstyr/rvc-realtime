import type { ReplayManifest, ReplayMessage, ReplayOptions } from "../../../api/debug";
import { client } from "../../../store";
import type { AdaptiveWorkerReply, AdaptiveWorkerRequest } from "./adaptive.worker";
import { ADAPTIVE_VERSION, COARSE_SHIFTS, recommend, type TrialMetrics } from "./adaptiveMetrics";

export interface MeasuredTake {
  manifest: ReplayManifest;
  wav: Blob;
  metrics: TrialMetrics;
}

export function profileKey(manifest: ReplayManifest) {
  return JSON.stringify([
    ADAPTIVE_VERSION,
    manifest.commit,
    manifest.version,
    manifest.seed,
    manifest.backend,
    manifest.model_sha256,
    manifest.index_sha256,
    manifest.index_revision,
    manifest.sample_rate,
    manifest.settings.global,
    manifest.settings.model,
  ]);
}

function workerRequest(worker: Worker, data: AdaptiveWorkerRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<AdaptiveWorkerReply>((resolve, reject) => {
    const events = new AbortController();
    const fail = (message: string) => {
      events.abort();
      reject(new Error(message));
    };
    signal.addEventListener("abort", () => fail("cancelled"), { signal: events.signal });
    worker.addEventListener("error", () => fail("measure"), { signal: events.signal });
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<AdaptiveWorkerReply>) => {
        events.abort();
        if ("error" in data) reject(new Error(data.error));
        else resolve(data);
      },
      { signal: events.signal },
    );
    worker.postMessage(data);
  });
}

function convert(
  rate: number,
  pcm: ArrayBuffer,
  options: ReplayOptions,
  signal: AbortSignal,
  progress: (p: number) => void,
) {
  signal.throwIfAborted();
  return new Promise<{ wav: Blob; result: Extract<ReplayMessage, { type: "result" }> }>((resolve, reject) => {
    const socket = client.openReplay();
    const listeners = new AbortController();
    let result: Extract<ReplayMessage, { type: "result" }> | undefined;
    const release = () => {
      listeners.abort();
      socket.close();
    };
    const fail = (code: string) => {
      release();
      reject(new Error(code));
    };
    const events = { signal: listeners.signal };
    signal.addEventListener("abort", () => fail("cancelled"), events);
    socket.addEventListener(
      "open",
      () => {
        socket.send(JSON.stringify({ sample_rate: rate, options }));
        socket.send(pcm);
      },
      events,
    );
    socket.addEventListener("error", () => fail("network"), events);
    socket.addEventListener("close", () => fail("network"), events);
    socket.addEventListener(
      "message",
      ({ data }) => {
        try {
          if (data instanceof Blob) {
            if (!result || data.size !== 56 + 4 * result.manifest.output_frames) return fail("network");
            release();
            resolve({ wav: data.slice(0, data.size, "audio/wav"), result });
            return;
          }
          const message = JSON.parse(String(data)) as ReplayMessage;
          if (message.type === "error") fail(message.code);
          else if (message.type === "result" && message.manifest.schema_version === 1) result = message;
          else if (message.type === "progress") {
            progress(
              message.progress.engine_ready
                ? Math.floor((100 * message.progress.processed_frames) / message.progress.input_frames)
                : 0,
            );
          }
        } catch {
          fail("network");
        }
      },
      events,
    );
  });
}

export async function runAdaptive(
  file: File,
  options: ReplayOptions,
  signal: AbortSignal,
  progress: (index: number, shift: number, percent: number) => void,
  onTake: (take: MeasuredTake) => void,
) {
  const worker = new Worker(new URL("./adaptive.worker.ts", import.meta.url), { type: "module" });
  const guard = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
  try {
    const input = await workerRequest(worker, { file }, guard);
    if (!("pcm" in input)) throw new Error("wave");
    const candidates = [...COARSE_SHIFTS];
    const takes: MeasuredTake[] = [];
    for (const [index, shift] of candidates.entries()) {
      progress(index + 1, shift, 0);
      const { wav, result } = await convert(
        input.rate,
        input.pcm,
        { ...options, formant_shift: shift, capture_features: true },
        guard,
        (percent) => progress(index + 1, shift, percent),
      );
      const { manifest, features } = result;
      const base = takes[0]?.manifest;
      if (
        manifest.formant_shift !== shift ||
        (base &&
          (base.input_pcm_sha256 !== manifest.input_pcm_sha256 || profileKey(base) !== profileKey(manifest)))
      ) {
        throw new Error("changed");
      }
      const reply = await workerRequest(
        worker,
        {
          wav,
          manifest,
          pitch: manifest.has_f0 ? (manifest.settings.model?.pitch_shift ?? 0) : 0,
          hits: (features ?? []).map(({ sample, hits }) => ({ sample, hits })),
        },
        guard,
      );
      if (!("metrics" in reply)) throw new Error("measure");
      const take = { wav, manifest, metrics: reply.metrics };
      takes.push(take);
      onTake(take);
      if (index + 1 === COARSE_SHIFTS.length) {
        const best = recommend(takes.map(({ metrics }) => metrics));
        if (best !== null && best !== 0) {
          candidates.push(...[best - 0.5, best + 0.5].filter((next) => Math.abs(next) <= 3));
        }
      }
    }
    return recommend(takes.map(({ metrics }) => metrics));
  } catch (error) {
    if (guard.aborted && !signal.aborted) throw new Error("timeout");
    throw error;
  } finally {
    worker.terminate();
  }
}
