import type { Alignment, PitchCapture } from "./alignment";
import type { AcousticProfile, PitchTrack } from "./analysis";

export interface PitchPairRequest {
  input: File;
  output: File;
  trace?: File;
  profile?: AcousticProfile;
}

export interface PitchPair {
  input: PitchTrack;
  output: PitchTrack;
  inputSeconds: number;
  outputSeconds: number;
  alignment: Alignment | null;
  capture: PitchCapture | null;
}

export type PitchPairReply = { result: PitchPair } | { error: "wave" | "trace" };
