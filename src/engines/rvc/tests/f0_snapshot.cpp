#include "../src/rvcn_f0_snapshot.hpp"
#include "rvcn/layer_capture.hpp"

#include <array>
#include <cstdio>
#include <cstdlib>
#include <limits>

static void check(bool condition, const char* message) {
  if (condition) return;
  std::fprintf(stderr, "%s\n", message);
  std::exit(1);
}

int main() {
  rvcn_f0_snapshot snap{};
  std::array<float, 180> conditioning{};
  for (size_t i = 0; i < conditioning.size(); ++i) conditioning[i] = 300.f + float(i);
  const auto raw = [](int i) { return 150.f + float(i); };
  const auto coarse = [](int i) { return i + 1; };

  rvcn::debug::copy_f0_frames(snap, 16000, 8000, 4960, 32, 50, 20, true,
                             conditioning.data(), raw, coarse);
  check(snap.frame_count == 28 && snap.sample_rate == 16000 && snap.hop_samples == 160,
        "rolling F0 frame count and rate");
  check(snap.rmvpe_first_sample == 19520 && snap.conditioning_first_sample == 19520 &&
        snap.synth_tail_first_sample == 19200, "rolling F0 offsets");
  check(snap.frames[0].rmvpe_hz == 153.f && snap.frames[0].conditioning_hz == 322.f &&
        snap.frames[0].coarse_pitch == 23, "rolling F0 first pair");
  check(snap.frames[27].rmvpe_hz == 180.f && snap.frames[27].conditioning_hz == 349.f,
        "rolling F0 last pair");

  rvcn::debug::copy_f0_frames(snap, -4000, 1600, 2080, 14, 10, 2, true,
                             conditioning.data(), raw, coarse);
  check(snap.frame_count == 10 && snap.rmvpe_first_sample == -4000 &&
        snap.conditioning_first_sample == -4000, "rolling F0 initial padding");
  rvcn::debug::copy_f0_frames(snap, -4000, 1600, 2240, 15, 10, 2, true,
                             conditioning.data(), raw, coarse);
  check(snap.frame_count == 10 && snap.frames[0].rmvpe_hz == 154.f,
        "rolling F0 cache tail clipped by the synthesis window");

  rvcn::debug::copy_f0_frames(snap, 0, 28800, 28800, 181, 180, 136, false,
                             conditioning.data(), raw, coarse);
  check(snap.frame_count == RVCN_F0_SNAPSHOT_MAX_FRAMES && snap.rmvpe_first_sample == 8320 &&
        snap.conditioning_first_sample == 8320 && snap.synth_tail_first_sample == 21760,
        "full F0 frame cap, start offset, and synthesis tail");
  check(snap.frames[0].rmvpe_hz == 202.f && snap.frames[127].rmvpe_hz == 329.f &&
        snap.frames[127].conditioning_hz == 479.f, "full F0 excludes the extra RMVPE frame");

  conditioning[179] = std::numeric_limits<float>::infinity();
  rvcn::debug::copy_f0_frames(snap, 0, 28800, 28800, 181, 180, 136, false,
                             conditioning.data(), raw, coarse);
  check(snap.frame_count == 0, "nonfinite F0 window is discarded");

  rvcn::debug::LayerCapture layer{};
  layer.data.layer = 5;
  layer.window_start = -320;
  const std::array<float, 6> tensor = {0, 2, 4, -2, std::numeric_limits<float>::infinity(),
                                      std::numeric_limits<float>::quiet_NaN()};
  layer.capture(4, tensor.data(), 2, 3, 320, 200);
  check(!layer.data.rows, "only the selected layer is captured");
  layer.capture(5, tensor.data(), 2, 3, 320, 200);
  check(layer.data.first_sample == -120 && layer.data.rows == 2 && layer.data.columns == 3,
        "layer shape and source coordinate");
  check(layer.data.finite == 4 && layer.data.nan == 1 && layer.data.infinite == 1 &&
        layer.data.mean == 1 && layer.data.minimum == -2 && layer.data.maximum == 4,
        "layer finite and nonfinite statistics");
  check(layer.data.histogram[0] == 1 && layer.data.histogram[RVCN_LAYER_HISTOGRAM_BINS - 1] == 1,
        "histogram includes both extrema");
  layer.capture(5, tensor.data(), 1, 2, 160);
  check(layer.data.rows == 2 && layer.data.values[3] == -2, "capture remains owned until rearmed");
}
