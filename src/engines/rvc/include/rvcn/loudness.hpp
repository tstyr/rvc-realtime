// rvc-native: makes the loudness of the converted voice follow the loudness of the input ("volume envelope mixing").
//
// The official real-time GUI of RVC (realtime_gui.py, MIT, commit 81eed5e8) scales the converted audio by
// (rms_in / max(rms_out, 1e-3)) ^ (1 - rms_mix_rate) with RMS values of 40 ms windows every 10 ms, before its SOLA step.
// Re-implemented from that behaviour (no code copied):
//   - amount = 1 - rms_mix_rate: 0 leaves the audio alone, 1 follows the input completely
//   - a window that reaches over the end of the range uses the samples it has (librosa pads with zeros); it is cut at the
//     same place for both signals, so the ratio is the same
// Deliberate differences:
//   - the gain is limited to kMaxGain: the official code amplifies a nearly silent output by up to 60 dB
//   - the gain, not the two RMS curves, is interpolated between the 10 ms points
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>

namespace rvcn {

struct LoudnessFollow {
  static constexpr float kFloor = 1e-3f;    // RMS of the output below which it counts as silent (-60 dBFS)
  static constexpr float kMaxGain = 4.f;    // +12 dB
  static constexpr int kInPerFrame = 160;   // 10 ms at 16 kHz

  // Scales `out` in place.  in: frames * 160 samples at 16 kHz; out: frames * out_per_frame samples of the same time
  // span.  scratch: at least scratch_size(frames) floats.  Does not allocate.
  static size_t scratch_size(int frames) { return size_t(frames) * 2; }
  static void apply(const float* in, float* out, int frames, int out_per_frame, float amount, float* scratch) {
    if (!(amount > 0.f) || frames < 1) return;
    float *ein = scratch, *eout = scratch + frames;  // energy of each 10 ms frame
    for (int f = 0; f < frames; ++f) {
      ein[f] = energy(in + size_t(f) * kInPerFrame, kInPerFrame);
      eout[f] = energy(out + size_t(f) * size_t(out_per_frame), out_per_frame);
    }
    float g0 = gain(ein, eout, frames, 0, out_per_frame, amount);
    const float step = 1.f / float(out_per_frame);
    for (int f = 0; f < frames; ++f) {
      const float g1 = gain(ein, eout, frames, f + 1, out_per_frame, amount);
      float* o = out + size_t(f) * size_t(out_per_frame);
      for (int i = 0; i < out_per_frame; ++i) o[i] *= g0 + (g1 - g0) * (float(i) * step);
      g0 = g1;
    }
  }

 private:
  static float energy(const float* x, int n) {
    float e = 0.f;
    for (int i = 0; i < n; ++i) e += x[i] * x[i];
    return e;
  }
  // gain at the boundary before frame `at`: the window is the two frames on each side
  static float gain(const float* ein, const float* eout, int frames, int at, int out_per_frame, float amount) {
    const int a = std::max(0, at - 2), b = std::min(frames, at + 2);
    float si = 0.f, so = 0.f;
    for (int f = a; f < b; ++f) {
      si += ein[f];
      so += eout[f];
    }
    const float n = float(b - a);
    const float rms_in = std::sqrt(si / (n * float(kInPerFrame)));
    const float rms_out = std::max(std::sqrt(so / (n * float(out_per_frame))), kFloor);
    const float g = std::pow(rms_in / rms_out, amount);
    return std::isfinite(g) ? std::min(g, kMaxGain) : 0.f;
  }
};

}  // namespace rvcn
