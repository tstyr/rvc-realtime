#pragma once
#include <array>
#include <random>
#include "rvcn/index.hpp"
#include "rvcn/rvcn.h"

struct rvcn_index_explorer {
  static constexpr size_t kFileLimit = size_t(384) << 20;
  static constexpr uint32_t kPointLimit = 4096;
  static constexpr int D = rvcn::FeatureIndex::D;
  using Axis = std::array<float, D>;

  rvcn::FeatureIndex index;
  rvcn::ThreadPool pool{1};
  rvcn_index_view view{};
  std::vector<rvcn_index_point> points;
  Axis mean{};
  std::array<Axis, 3> basis{};

  rvcn_index_explorer(const char* path, uint32_t samples, uint32_t seed) : index(path, false, kFileLimit) {
    const double start = rvcn::now_ms();
    index.prepare(1);
    const size_t count = std::min<size_t>(samples, index.ntotal);
    std::vector<size_t> rows;
    rows.reserve(count);
    std::mt19937 random(seed);
    std::array<double, D> sum{};
    for (size_t i = 0; i < count; ++i) {
      const size_t first = i * index.ntotal / count;
      const size_t last = (i + 1) * index.ntotal / count;
      const size_t row = first + random() % (last - first);
      rows.push_back(row);
      const float* v = index.vector_at(row);
      for (int d = 0; d < D; ++d) sum[d] += v[d];
    }
    for (int d = 0; d < D; ++d) mean[d] = float(sum[d] / double(count));
    std::vector<float> centered(count * D);
    double total = 0.;
    for (size_t i = 0; i < count; ++i) {
      const float* source = index.vector_at(rows[i]);
      for (int d = 0; d < D; ++d) {
        const double value = double(source[d]) - mean[d];
        centered[i * D + d] = float(value);
        total += value * value;
      }
    }
    if (!std::isfinite(total) || total > std::numeric_limits<float>::max() / 4)
      throw std::runtime_error("index: unsupported magnitude for PCA");
    if (total > 0.) {
      for (size_t k = 0; k < basis.size(); ++k) {
        Axis axis{};
        for (float& value : axis) value = random() % 2 == 0 ? 1.f : -1.f;
        for (int iter = 0; iter < 28; ++iter) {
          Axis next{};
          for (size_t i = 0; i < count; ++i) {
            const float* row = centered.data() + i * D;
            const float weight = rvcn::FeatureIndex::dot(row, axis.data());
            for (int d = 0; d < D; ++d) next[d] += row[d] * weight;
          }
          for (size_t j = 0; j < k; ++j) {
            const float overlap = rvcn::FeatureIndex::dot(next.data(), basis[j].data());
            for (int d = 0; d < D; ++d) next[d] -= overlap * basis[j][d];
          }
          double power = 0.;
          for (float v : next) power += double(v) * v;
          if (power <= total * total * 1e-14) {
            axis.fill(0.f);
            break;
          }
          const double magnitude = std::sqrt(power);
          for (int d = 0; d < D; ++d) axis[d] = float(next[d] / magnitude);
        }
        const auto peak = std::max_element(axis.begin(), axis.end(),
                                            [](float a, float b) { return std::abs(a) < std::abs(b); });
        if (*peak < 0.f) for (float& v : axis) v = -v;
        basis[k] = axis;
        double captured = 0.;
        for (size_t i = 0; i < count; ++i) {
          const double x = rvcn::FeatureIndex::dot(centered.data() + i * D, axis.data());
          captured += x * x;
        }
        view.explained[k] = float(std::clamp(captured / total, 0., 1.));
      }
    }
    points.reserve(count);
    for (size_t row : rows) points.push_back(point(row));
    view.index = {int64_t(index.ntotal), int64_t(index.nlist), int64_t(index.nprobe), int64_t(index.memory_bytes())};
    view.point_count = uint32_t(count);
    view.max_list = uint32_t(index.max_list);
    for (size_t i = 0; i < index.nlist; ++i) view.populated_lists += index.list_size(i) > 0;
    view.dimension = D;
    view.neighbors = rvcn::FeatureIndex::K;
    view.seed = seed;
    view.load_ms = index.load_ms;
    view.projection_ms = rvcn::now_ms() - start;
  }

  void project(const float* vector, float* position) const {
    for (size_t k = 0; k < basis.size(); ++k) {
      double value = 0.;
      for (int d = 0; d < D; ++d) value += (double(vector[d]) - mean[d]) * basis[k][d];
      position[k] = float(value);
      if (!std::isfinite(position[k])) throw std::runtime_error("index: non-finite projection");
    }
  }

  rvcn_index_point point(size_t row) const {
    const size_t list = index.list_at(row);
    rvcn_index_point p{uint64_t(row), index.id_at(row), uint32_t(list), uint32_t(index.list_size(list)), {}, {}};
    project(index.vector_at(row), p.position);
    project(index.centroids() + list * D, p.centroid);
    return p;
  }

  rvcn_index_selection select(size_t row, bool use_centroid) {
    const float* query = use_centroid ? index.centroids() + index.list_at(row) * D : index.vector_at(row);
    const double start = rvcn::now_ms();
    rvcn::FeatureIndex::Hit hit{};
    index.search(query, 1, pool, &hit);
    rvcn_index_selection out{};
    out.search_ms = rvcn::now_ms() - start;
    out.query = point(row);
    if (use_centroid) std::copy_n(out.query.centroid, 3, out.query.position);
    if (hit.n == 0) return out;
    float weights[rvcn::FeatureIndex::K];
    rvcn::FeatureIndex::normalized_weights(hit, weights);
    Axis mix{};
    rvcn::FeatureIndex::weighted(hit, mix.data());
    project(mix.data(), out.weighted);
    for (int i = 0; i < hit.n; ++i) {
      if (!std::isfinite(hit.dist[i])) throw std::runtime_error("index: non-finite search distance");
      out.hits[i] = {point(index.row_of(hit.vec[i])), hit.dist[i], weights[i]};
    }
    out.hit_count = uint32_t(hit.n);
    return out;
  }
};
