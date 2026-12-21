import type { DebugContext, DebugSample } from "../../api/debug";

const timingColumns = [
  "window_blocks",
  "last_ms",
  "p50_ms",
  "p95_ms",
  "p99_ms",
  "max_ms",
  "index_ms",
  "resample_ms",
  "deadline_misses",
] as const;
const queueColumns = [
  "device_input_ms",
  "stream_input_ms",
  "device_output_ms",
  "input_dropped_ms",
  "stream_dropped_ms",
  "device_input_overruns",
  "device_output_underruns",
  "monitor_underruns",
  "monitor_overruns",
] as const;
const stageColumns = ["noise_gate_ms", "hubert_ms", "f0_ms", "synth_ms"] as const;
const ringColumns = ["device_input", "device_output"] as const;
const ringFields = ["frames", "capacity_frames", "sample_rate"] as const;

export function captureCsv(samples: DebugSample[]): string {
  if (samples[0]?.snapshot.channel === "pitch") {
    const rows = [
      "session_id,elapsed_ms,block_id,engine_chunk,sample_rate_hz,rmvpe_sample,conditioning_sample,synth_tail_sample,rmvpe_hz,conditioning_hz,coarse_pitch",
    ];
    for (const { session_id, elapsed_ms, snapshot } of samples) {
      if (snapshot.channel !== "pitch" || !snapshot.pitch) continue;
      const pitch = snapshot.pitch;
      for (const [i, frame] of pitch.frames.entries()) {
        rows.push(
          [
            session_id,
            elapsed_ms,
            snapshot.block_id,
            pitch.chunk,
            pitch.sample_rate,
            pitch.rmvpe_first_sample + i * pitch.hop_samples,
            pitch.conditioning_first_sample + i * pitch.hop_samples,
            pitch.synth_tail_first_sample,
            ...frame,
          ].join(","),
        );
      }
    }
    return rows.join("\r\n") + "\r\n";
  }
  const performance = samples[0]?.snapshot.channel === "performance";
  const columns = performance
    ? [...timingColumns, ...stageColumns]
    : [...queueColumns, ...ringColumns.flatMap((ring) => ringFields.map((field) => `${ring}_${field}`))];
  const rows = [["session_id", "elapsed_ms", "block_id", "unsampled_blocks", ...columns].join(",")];
  for (const sample of samples) {
    const { snapshot } = sample;
    if (snapshot.channel === "pitch") continue;
    const values =
      snapshot.channel === "performance"
        ? [
            ...timingColumns.map((key) => snapshot.timings?.[key]),
            ...stageColumns.map((key) => snapshot.timings?.stages?.[key]),
          ]
        : [
            ...queueColumns.map((key) => snapshot.queues[key]),
            ...ringColumns.flatMap((ring) => ringFields.map((field) => snapshot.queues[ring]?.[field])),
          ];
    rows.push(
      [sample.session_id, sample.elapsed_ms, snapshot.block_id, sample.unsampled_blocks, ...values].join(","),
    );
  }
  return rows.join("\r\n") + "\r\n";
}

export function saveCapture(format: "csv" | "json", context: DebugContext, samples: DebugSample[]) {
  const text =
    format === "csv" ? captureCsv(samples) : JSON.stringify({ schema_version: 1, context, samples }, null, 2);
  const filename = `rvc-debug-${samples[0]?.snapshot.channel ?? "capture"}.${format}`;
  saveBlob(new Blob([text], { type: format === "csv" ? "text/csv" : "application/json" }), filename);
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
