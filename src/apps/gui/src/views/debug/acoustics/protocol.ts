import type { AcousticProfile, PitchTrack, Spectrogram, SpectrumSummary, waveformLevels } from "./analysis";

export const waveRoles = ["raw", "processed", "output"] as const;
export type WaveRole = (typeof waveRoles)[number];
export type AnalysisMode = "spectrogram" | "formants";
export type AnalysisRange = { start: number; end: number };

export interface AnalysisRequest {
  mode: AnalysisMode;
  profile?: AcousticProfile;
  range?: AnalysisRange;
  inputs: { role: WaveRole; bytes: ArrayBuffer }[];
}

export interface AcousticResult {
  role: WaveRole;
  sourceRate: number;
  duration: number;
  levels: ReturnType<typeof waveformLevels>;
  spectrum?: Spectrogram;
  spectrumSummary?: SpectrumSummary;
  pitch?: PitchTrack;
}

export type AnalysisReply =
  { type: "analysis"; outputs: AcousticResult[] } | { type: "error"; detail: string };
