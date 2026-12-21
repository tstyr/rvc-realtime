import type { ReplayManifest, ReplayMessage, ReplayOptions } from "../../../api/debug";
import { client } from "../../../store";
import type { AdaptiveSource, AdaptiveWorkerReply, AdaptiveWorkerRequest } from "./adaptive.worker";
import {
  ADAPTIVE_VERSION,
  COARSE_SHIFTS,
  MAX_HOLDOUT_TRIALS,
  calibrationCandidates,
  recommend,
  type TrialMetrics,
} from "./adaptiveMetrics";

interface ReplayAudioTake {
  manifest: ReplayManifest;
  wav: Blob;
}

export interface MeasuredTake extends ReplayAudioTake {
  holdout?: ReplayAudioTake;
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
    manifest.feature_extractor_sha256,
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
  holdout: File | undefined,
  options: ReplayOptions,
  signal: AbortSignal,
  progress: (source: AdaptiveSource, index: number, shift: number, percent: number) => void,
  onTake: (take: MeasuredTake) => void,
) {
  const worker = new Worker(new URL("./adaptive.worker.ts", import.meta.url), { type: "module" });
  const guard = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
  try {
    const inputs = await workerRequest(worker, { file, holdout }, guard);
    if (!("calibration" in inputs)) throw new Error("wave");
    const effective = { ...options };
    delete effective.capture_f0;
    delete effective.capture_processed;
    delete effective.capture_layer;
    const candidates = [...COARSE_SHIFTS];
    const takes: MeasuredTake[] = [];
    let ordinal = 0;
    const runTrial = async (source: AdaptiveSource, shift: number, reference?: ReplayManifest) => {
      const input = inputs[source];
      if (!input) throw new Error("wave");
      const index = ++ordinal;
      progress(source, index, shift, 0);
      const { wav, result } = await convert(
        input.rate,
        input.pcm,
        { ...effective, formant_shift: shift, capture_features: true },
        guard,
        (percent) => progress(source, index, shift, percent),
      );
      const { manifest, features } = result;
      const base = takes[0]?.manifest;
      if (
        manifest.formant_shift !== shift ||
        (base && profileKey(base) !== profileKey(manifest)) ||
        (reference && reference.input_pcm_sha256 !== manifest.input_pcm_sha256)
      ) {
        throw new Error("changed");
      }
      const reply = await workerRequest(
        worker,
        {
          source,
          wav,
          manifest,
          pitch: manifest.has_f0 ? (manifest.settings.model?.pitch_shift ?? 0) : 0,
          hits: (features ?? []).map(({ sample, hits }) => ({ sample, hits })),
        },
        guard,
      );
      if (!("window" in reply)) throw new Error("measure");
      return { wav, manifest, measurement: reply };
    };
    const rounds = () => takes.map(({ metrics }) => metrics);
    for (const [index, shift] of candidates.entries()) {
      const { wav, manifest, measurement } = await runTrial("calibration", shift, takes[0]?.manifest);
      const take = {
        wav,
        manifest,
        metrics: {
          shift,
          calibration: measurement.window,
          holdout: measurement.splitHoldout,
          rtf: measurement.rtf,
        },
      };
      takes.push(take);
      onTake(take);
      if (index + 1 === COARSE_SHIFTS.length) {
        const best = calibrationCandidates(rounds())[0]?.shift;
        if (best !== undefined) {
          candidates.push(...[best - 0.5, best + 0.5].filter((next) => Math.abs(next) <= 3));
        }
      }
    }
    if (inputs.holdout) {
      const shortlist = [
        0,
        ...calibrationCandidates(rounds(), true)
          .slice(0, MAX_HOLDOUT_TRIALS - 1)
          .map(({ shift }) => shift),
      ];
      let reference: ReplayManifest | undefined;
      for (const shift of shortlist) {
        const { wav, manifest, measurement } = await runTrial("holdout", shift, reference);
        reference ??= manifest;
        const index = takes.findIndex(({ metrics }) => metrics.shift === shift);
        const calibration = takes[index]!;
        const checked = {
          ...calibration,
          holdout: { wav, manifest },
          metrics: {
            ...calibration.metrics,
            holdout: measurement.window,
            holdout_rtf: measurement.rtf,
          },
        };
        takes[index] = checked;
        onTake(checked);
      }
    }
    return recommend(rounds());
  } catch (error) {
    if (guard.aborted && !signal.aborted) throw new Error("timeout");
    throw error;
  } finally {
    worker.terminate();
  }
}
