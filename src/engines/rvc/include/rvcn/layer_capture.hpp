#pragma once

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <limits>
#include "rvcn.h"

namespace rvcn::debug {

struct LayerCapture {
  int64_t at;
  int64_t window_start = 0;
  rvcn_layer_snapshot data{};

  void capture(int layer, const float* values, int rows, int columns, int hop, int offset = 0) {
    if (layer != data.layer || data.rows || rows <= 0 || columns <= 0) return;
    const auto start = std::chrono::steady_clock::now();
    data.rows = rows;
    data.columns = columns;
    data.hop_samples = hop;
    data.first_sample = window_start + offset;
    const size_t count = size_t(rows) * columns;
    double sum = 0, squares = 0;
    double lo = std::numeric_limits<double>::infinity(), hi = -lo;
    for (size_t i = 0; i < count; ++i) {
      const double v = values[i];
      if (std::isnan(v)) { ++data.nan; continue; }
      if (!std::isfinite(v)) { ++data.infinite; continue; }
      ++data.finite;
      lo = std::min(lo, v);
      hi = std::max(hi, v);
      sum += v;
      squares += v * v;
    }
    if (data.finite) {
      data.minimum = lo;
      data.maximum = hi;
      data.mean = sum / data.finite;
      data.stddev = std::sqrt(std::max(0.0, squares / data.finite - data.mean * data.mean));
      data.norm = std::sqrt(squares);
      if (hi == lo) {
        data.histogram[0] = data.finite;
      } else {
        const double scale = double(RVCN_LAYER_HISTOGRAM_BINS) / (hi - lo);
        for (size_t i = 0; i < count; ++i) {
          const double v = values[i];
          if (std::isfinite(v))
            ++data.histogram[std::min(int((v - lo) * scale), int(RVCN_LAYER_HISTOGRAM_BINS) - 1)];
        }
      }
    }
    data.sampled_rows = std::min(rows, int(RVCN_LAYER_SAMPLE_ROWS));
    data.sampled_columns = std::min(columns, int(RVCN_LAYER_SAMPLE_COLUMNS));
    const auto index = [](int i, int samples, int length) {
      return samples <= 1 ? 0 : i * (length - 1) / (samples - 1);
    };
    for (int y = 0; y < data.sampled_rows; ++y) {
      const float* row = values + size_t(index(y, data.sampled_rows, rows)) * columns;
      for (int x = 0; x < data.sampled_columns; ++x)
        data.values[y * data.sampled_columns + x] = row[index(x, data.sampled_columns, columns)];
    }
    data.capture_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
  }
};

}  // namespace rvcn::debug
