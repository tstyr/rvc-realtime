// The parts of Quality (include/rvcn/quality.hpp) that can be checked without a model.
#include "rvcn/pipeline.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <vector>

using namespace rvcn;

static void check(bool condition, const char* message) {
  if (condition) return;
  std::fprintf(stderr, "%s\n", message);
  std::exit(1);
}

static void unvoiced_pitch() {
  // two frames missing inside a vowel are filled, a consonant of five frames stays unvoiced
  const std::vector<double> f0 = {200, 200, 0, 0, 210, 210, 0, 0, 0, 0, 0, 220, 220, 220};
  const int n = int(f0.size());
  std::vector<double> a = f0, b = f0;
  std::vector<int32_t> pa(f0.size()), pb(f0.size());
  std::vector<float> fa(f0.size()), fb(f0.size());
  std::vector<uint8_t> voiced(f0.size());
  Pipeline::post_f0(a.data(), n, 12.0, pa.data(), fa.data());
  Pipeline::post_f0(b.data(), n, 12.0, pb.data(), fb.data(), voiced.data());
  for (int i = 0; i < n; ++i) {
    const bool consonant = i >= 6 && i <= 10;
    check(fa[size_t(i)] >= 400.f, "the default must interpolate over unvoiced frames");
    if (consonant) check(fb[size_t(i)] == 0.f && pb[size_t(i)] == 1, "an unvoiced frame must get 0 Hz and coarse pitch 1");
    else check(fb[size_t(i)] == fa[size_t(i)] && pb[size_t(i)] == pa[size_t(i)], "a voiced frame or a short gap was changed");
  }
  // nothing voiced, and one voiced frame at the end
  std::vector<double> none(8, 0.0);
  voiced_frames(none.data(), 8, voiced.data());
  for (int i = 0; i < 8; ++i) check(!voiced[size_t(i)], "silence must stay unvoiced");
  none[7] = 100.0;
  voiced_frames(none.data(), 8, voiced.data());
  check(voiced[7] && !voiced[4], "a voiced frame at the edge must be kept without spreading");
}

static void phase_continues() {
  // two windows that are `shift` frames apart over one pitch curve must agree about the phase at every common frame
  const int frames = 54, first = 40, shift = 8, upp = 400, sr = 40000, anchor = SourcePhase::anchor_frame(frames, first, shift);
  check(anchor > first && anchor + shift <= frames, "the anchor has to be decoded by both windows");
  std::vector<float> curve(400);
  for (size_t i = 0; i < curve.size(); ++i) curve[i] = 180.f + 40.f * std::sin(float(i) * 0.13f);
  SourcePhase p;
  double previous = 0.0;
  for (int w = 0; w < 20; ++w) {
    const float* pitch = curve.data() + w * shift;
    const double start = p.start(pitch, first, anchor, upp, sr);
    if (w == 0) check(start == 0.0, "the first window starts at phase 0");
    double at = previous;  // phase of the previous window at the first frame of this one
    for (int i = 0; i < shift; ++i) at += double(curve[size_t((w - 1 + (w == 0)) * shift + first + i)]) * upp / sr;
    double d = start - at;
    d -= std::round(d);
    if (w > 0) check(std::fabs(d) < 1e-6, "the phase jumps between two windows");
    p.finish(pitch, first, anchor, shift, upp, sr);
    previous = start;
  }
  p.reset();
  check(p.start(curve.data(), first, anchor, upp, sr) == 0.0, "reset must forget the phase");
}

static void noise_moves_along() {
  NormalRng a, b;
  a.seed(7);
  b.seed(7);
  std::vector<float> x(1000 + 8), y(1000 + 8);
  a.fill(x.data(), 1000);
  b.fill(y.data(), 1000);
  b.advance(y.data(), 1000, 160);
  check(std::memcmp(y.data(), x.data() + 160, 840 * sizeof(float)) == 0, "the overlap must keep its random numbers");
  check(std::memcmp(y.data() + 840, x.data() + 840, 160 * sizeof(float)) != 0, "the new part needs new random numbers");
}

static void joins() {
  const int xf = 2000, sola = 400;
  std::vector<float> tail(size_t(xf + sola)), carry(static_cast<size_t>(xf));
  for (size_t i = 0; i < tail.size(); ++i) tail[i] = 0.3f * std::sin(float(i) * 0.031f);
  for (size_t i = 0; i < carry.size(); ++i) carry[i] = 0.3f * std::sin(float(i + 57) * 0.031f);
  const SolaJoin plain = Sola::search(tail.data(), carry.data(), xf, sola, false, 300);
  check(plain.score > 0.99f && std::abs(plain.offset - 57) <= 1, "the best position was not found");
  check(Sola::search(tail.data(), carry.data(), xf, sola, true, 300).offset == plain.offset, "a clearly better position must be taken");
  check(Sola::search(tail.data(), carry.data(), xf, sola, true, 60).offset == 60, "an equally good position must not cause a jump");
  std::mt19937 rng(3);
  std::normal_distribution<float> noise(0.f, 0.1f);
  for (float& v : carry) v = noise(rng);
  const SolaJoin rough = Sola::search(tail.data(), carry.data(), xf, sola, true, 123);
  check(rough.offset == 123, "noise must not move the join");
  std::fill(carry.begin(), carry.end(), 0.f);
  check(Sola::search(tail.data(), carry.data(), xf, sola, true, 123).offset == 123, "silence must not move the join");
  check(Sola::search(tail.data(), carry.data(), xf, sola, false, 123).offset == 0, "the default starts at 0 after silence");
  check(Sola::power(0.5f, 1.f) == 1.f && std::fabs(Sola::power(0.5f, 0.f) - std::sqrt(2.f)) < 1e-6f, "wrong crossfade gain");
  check(Sola::power(0.f, 0.f) == 1.f && Sola::power(1.f, 0.f) == 1.f, "the ends of the crossfade must not be scaled");
}

int main() {
  unvoiced_pitch();
  phase_continues();
  noise_moves_along();
  joins();
  std::puts("OK");
  return 0;
}
