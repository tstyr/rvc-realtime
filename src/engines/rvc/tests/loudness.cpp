#include "rvcn/loudness.hpp"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <vector>

static void check(bool condition, const char* message) {
  if (condition) return;
  std::fprintf(stderr, "%s\n", message);
  std::exit(1);
}

static std::vector<float> tone(int n, double rate, double hz, float level) {
  std::vector<float> x(static_cast<size_t>(n));
  for (int i = 0; i < n; ++i) x[size_t(i)] = level * float(std::sin(2.0 * 3.14159265358979 * hz * i / rate));
  return x;
}
static double rms(const float* x, int n) {
  double e = 0;
  for (int i = 0; i < n; ++i) e += double(x[i]) * x[i];
  return std::sqrt(e / n);
}
static double db(double ratio) { return 20.0 * std::log10(ratio); }

int main() {
  using L = rvcn::LoudnessFollow;
  const int frames = 40;
  for (const int per : {320, 400, 480}) {  // 32 / 40 / 48 kHz
    const double rate = per * 100.0;
    std::vector<float> scratch(L::scratch_size(frames));

    // amount 0 must not touch a single bit
    const std::vector<float> in = tone(frames * 160, 16000, 200, 0.2f), out0 = tone(frames * per, rate, 330, 0.5f);
    std::vector<float> out = out0;
    L::apply(in.data(), out.data(), frames, per, 0.f, scratch.data());
    check(std::memcmp(out.data(), out0.data(), out.size() * sizeof(float)) == 0, "amount 0 changed the audio");

    // steady tones: amount 1 gives the level of the input, 0.5 the geometric mean of both
    L::apply(in.data(), out.data(), frames, per, 1.f, scratch.data());
    check(std::fabs(db(rms(out.data(), frames * per) / rms(in.data(), frames * 160))) < 0.2, "amount 1 misses the input level");
    out = out0;
    L::apply(in.data(), out.data(), frames, per, 0.5f, scratch.data());
    const double middle = std::sqrt(rms(in.data(), frames * 160) * rms(out0.data(), frames * per));
    check(std::fabs(db(rms(out.data(), frames * per) / middle)) < 0.2, "amount 0.5 misses the middle level");

    // a 20 dB step in the input appears in the output; the settled parts are compared (40 ms windows)
    std::vector<float> step = in;
    for (size_t i = step.size() / 2; i < step.size(); ++i) step[i] *= 0.1f;
    out = out0;
    L::apply(step.data(), out.data(), frames, per, 1.f, scratch.data());
    const int part = (frames / 2 - 4) * per;
    const double fall = db(rms(out.data(), part) / rms(out.data() + (frames / 2 + 4) * per, part));
    check(std::fabs(fall - 20.0) < 0.3, "a 20 dB step is not followed");

    // silent input: silent output, whatever the model produced
    const std::vector<float> silent(size_t(frames) * 160, 0.f);
    out = out0;
    L::apply(silent.data(), out.data(), frames, per, 1.f, scratch.data());
    for (const float v : out) check(v == 0.f, "silent input leaves audio");

    // almost silent output is not blown up beyond the limit, and silence stays silence
    out = tone(frames * per, rate, 330, 0.001f);
    const double before = rms(out.data(), frames * per);
    L::apply(in.data(), out.data(), frames, per, 1.f, scratch.data());
    check(rms(out.data(), frames * per) <= before * L::kMaxGain * 1.001, "gain above the limit");
    out.assign(size_t(frames) * size_t(per), 0.f);
    L::apply(in.data(), out.data(), frames, per, 1.f, scratch.data());
    for (const float v : out) check(v == 0.f, "silent output became audible");

    // the gain has no jumps: neighbouring samples of a constant signal stay close
    out.assign(size_t(frames) * size_t(per), 0.3f);
    L::apply(step.data(), out.data(), frames, per, 1.f, scratch.data());
    for (size_t i = 1; i < out.size(); ++i) check(std::fabs(out[i] - out[i - 1]) < 0.002f, "gain jumps");

    // a non-finite input sample must not spread as NaN
    std::vector<float> broken = in;
    broken[1000] = std::numeric_limits<float>::quiet_NaN();
    out = out0;
    L::apply(broken.data(), out.data(), frames, per, 1.f, scratch.data());
    for (const float v : out) check(std::isfinite(v), "a NaN in the input reached the output");
  }
  std::puts("loudness: ok");
}
