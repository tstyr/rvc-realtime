// rvc-native: optional changes to the streaming conversion that aim at a more natural voice.
//
// Everything here is off by default; with every option off the stream computes what it computed before, bit for bit.
//
//   unvoiced  The pitch given to the synthesizer is 0 in unvoiced frames.  The released RVC (infer/lib/rtrvc.py,
//             infer/modules/vc/pipeline.py and the training side extract_f0_rmvpe.py, tag 20240604) stores and uses the
//             RMVPE estimate as it is, so a voice model has learned "0 Hz = noise source, coarse pitch 1" for consonants
//             and breath.  Interpolating over those frames makes the generator run its sine source there, and it also
//             keeps `protect` (which looks for pitch < 1 Hz) from applying to most consonants.  Experimental: with the
//             model used for the measurements in docs/adr/natural-voice-options.md no clear gain was found.
//   coherent  Consecutive windows overlap, but every window used to draw new random numbers and to start the sine source
//             at phase 0, so the overlapping parts were two different renderings of the same moment.  With this option the
//             random numbers and the source phase belong to a position in time and are carried from window to window.
//   steady    SOLA keeps its previous offset unless another one is clearly better, and the crossfade keeps the power of
//             the signal when the two sides are not correlated.
//   adaptive_index  (index.hpp) the mixing ratio of a frame follows how close the index vectors are.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace rvcn {

struct Quality {
  bool unvoiced = false;
  bool coherent = false;
  bool steady = false;
  float adaptive_index = 0.f;  // 0..1
};

// Which frames count as voiced: the RMVPE decision with gaps of up to two frames (20 ms) closed, so that a dropout inside
// a vowel does not switch the source.  Morphological closing with three frames, frames beyond the ends count as voiced in
// the second step.  The DirectML graph (F0Graph::voiced) computes the same.
inline void voiced_frames(const double* f0, int n, uint8_t* voiced) {
  const auto any_near = [&](int i) {  // any voiced frame among i - 1, i, i + 1
    for (int j = std::max(0, i - 1); j <= std::min(n - 1, i + 1); ++j)
      if (f0[j] > 0.0) return true;
    return false;
  };
  for (int i = 0; i < n; ++i) {
    bool all = true;
    for (int j = std::max(0, i - 1); j <= std::min(n - 1, i + 1); ++j) all = all && any_near(j);
    voiced[i] = all;
  }
}

// Phase of the sine source in cycles.  The window that is being converted has to agree with the previous one where their
// outputs overlap, so the phase is matched at a frame in the middle of the overlap (`anchor`), not at the first decoded
// frame: the pitch of the frames in between may have been revised.
class SourcePhase {
 public:
  void reset() { valid_ = false; }
  bool valid() const { return valid_; }
  double target() const { return target_; }  // phase at the start of the anchor frame of the next window
  // Phase at the start of frame `first` for this window (0 without a previous window).
  double start(const float* pitchf, int first, int anchor, int upp, int sr) const {
    return valid_ ? wrap(target_ - advance(pitchf, first, anchor, upp, sr)) : 0.0;
  }
  // After a window: the frame that is the anchor now + `shift` is the anchor of the next window.
  void finish(const float* pitchf, int first, int anchor, int shift, int upp, int sr) {
    const double at = valid_ ? target_ : wrap(advance(pitchf, first, anchor, upp, sr));
    target_ = wrap(at + advance(pitchf, anchor, anchor + shift, upp, sr));
    valid_ = true;
  }
  static int anchor_frame(int frames, int skip_head, int shift) {
    return skip_head + std::max(0, frames - skip_head - shift) / 2;
  }

 private:
  static double wrap(double x) { return x - std::floor(x); }
  static double advance(const float* pitchf, int from, int to, int upp, int sr) {
    double c = 0.0;
    for (int i = from; i < to; ++i) c += double(pitchf[i]) * upp / sr;
    return c;
  }
  bool valid_ = false;
  double target_ = 0.0;
};

// Joining a new chunk to the tail kept from the previous one.
struct SolaJoin {
  int offset = 0;
  float score = 0.f;  // normalised correlation at `offset`; 0 when there was nothing to compare
};

struct Sola {
  static constexpr float kSilent = 1e-9f;   // energy of the kept tail below which there is nothing to match
  static constexpr float kMinScore = 0.4f;  // below: noise or silence, the position of the maximum means nothing
  static constexpr float kMargin = 0.05f;   // a new position has to be better than the previous one by this much

  // Among the sola + 1 start positions of `tail`, the one whose first xf samples correlate best with `carry`.
  // steady: stay at `previous` unless another position is clearly better.
  static SolaJoin search(const float* tail, const float* carry, int xf, int sola, bool steady, int previous) {
    SolaJoin r;
    float ce = 0.f;
    for (int i = 0; i < xf; ++i) ce += carry[i] * carry[i];
    if (!(ce > kSilent) || sola <= 0) {
      if (steady) r.offset = previous;
      if (ce > kSilent) {
        float dot = 0.f, energy = 0.f;
        for (int i = 0; i < xf; ++i) dot += tail[i] * carry[i], energy += tail[i] * tail[i];
        r.score = dot / std::sqrt(energy * ce + 1e-8f);
      }
      return r;
    }
    float best = -3.4e38f, energy = 0.f, at_previous = -3.4e38f;
    for (int i = 0; i < xf; ++i) energy += tail[i] * tail[i];
    for (int cand = 0; cand <= sola; ++cand) {
      float dot = 0.f;
      const float* seg = tail + cand;
      for (int i = 0; i < xf; ++i) dot += seg[i] * carry[i];
      const float score = dot / std::sqrt(energy * ce + 1e-8f);
      if (score > best) {
        best = score;
        r.offset = cand;
      }
      if (cand == previous) at_previous = score;
      if (cand < sola) {
        energy += tail[cand + xf] * tail[cand + xf] - tail[cand] * tail[cand];
        if (energy < 0.f) energy = 0.f;
      }
    }
    r.score = best;
    if (steady && (best < kMinScore || best - at_previous < kMargin)) {
      r.offset = previous;
      r.score = at_previous;
    }
    return r;
  }

  // Weight of both sides for a fade position w (0..1, new side): the plain crossfade loses up to 3 dB when the sides are
  // not correlated; this keeps the power for the measured correlation.  Exactly 1 for score >= 1.
  static float power(float w, float score) {
    const float c = std::min(1.f, std::max(0.f, score)), v = 1.f - w;
    return 1.f / std::sqrt(w * w + v * v + 2.f * c * w * v);
  }
};

}  // namespace rvcn
