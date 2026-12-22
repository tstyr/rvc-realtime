// Aligns the current RMVPE estimates with the conditioning frames that actually used them.
#pragma once
#include <algorithm>
#include <cmath>
#include "rvcn/rvcn.h"

namespace rvcn::debug {

constexpr int kF0Hop = 160;

template <class RawPitch, class CoarsePitch>
void copy_f0_frames(rvcn_f0_snapshot& out, int64_t window_start, int window_samples, int f0_samples,
                    int f0_frames, int synth_frames, int skip_head, bool rolling,
                    const float* conditioning, RawPitch raw_pitch, CoarsePitch coarse_pitch) {
  out.frame_count = 0;
  const int fresh = rolling ? f0_frames - 4 : f0_frames;
  const int matched = std::min(fresh, synth_frames);
  const int count = std::min(matched, int(RVCN_F0_SNAPSHOT_MAX_FRAMES));
  if (count <= 0) return;
  // Rolling mode discards the first three and last RMVPE frame and overwrites only the cache tail.
  // Full mode feeds the first synth_frames estimates to the model.
  const int raw_first = (rolling ? 3 + fresh : matched) - count;
  const int synth_first = matched - count + (rolling ? synth_frames - matched : 0);
  for (int i = 0; i < count; ++i) {
    const float raw = float(raw_pitch(raw_first + i));
    const float shifted = conditioning[synth_first + i];
    const auto coarse = coarse_pitch(synth_first + i);
    if (!std::isfinite(raw) || raw < 0.f || !std::isfinite(shifted) || shifted < 0.f ||
        !std::isfinite(double(coarse)) || coarse < 0 || coarse > 255) return;
    out.frames[i] = {raw, shifted, int32_t(coarse)};
  }
  out.sample_rate = 16000;
  out.hop_samples = kF0Hop;
  out.rmvpe_first_sample = window_start + window_samples - f0_samples + raw_first * kF0Hop;
  out.conditioning_first_sample = window_start + synth_first * kF0Hop;
  out.synth_tail_first_sample = window_start + skip_head * kF0Hop;
  out.frame_count = uint32_t(count);
}

}  // namespace rvcn::debug
