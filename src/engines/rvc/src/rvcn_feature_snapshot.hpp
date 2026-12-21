#pragma once
#include "rvcn/index.hpp"
#include "rvcn/rvcn.h"

namespace rvcn::debug {

template<class FinalValue>
void copy_features(rvcn_feature_snapshot& out, int64_t window_start, int frame, int source_frame,
                   const IndexMixer& mixer, const float* hubert, FinalValue final_value) {
  constexpr int D = FeatureIndex::D;
  const int query = source_frame - mixer.first_frame();
  const bool indexed = mixer.active() && query >= 0 && query < mixer.queries_last;
  const float* raw = indexed ? mixer.last_queries() + size_t(query) * D : hubert;
  if (!raw) return;
  for (int i = 0; i < D; ++i) {
    const float in = raw[i];
    const float mixed = indexed ? mixer.last_mix()[size_t(query) * D + i] : in;
    const float final = final_value(i);
    if (!std::isfinite(in) || !std::isfinite(mixed) || !std::isfinite(final)) return;
    out.input[i] = in;
    out.mixed[i] = mixed;
    out.protected_phone[i] = final;
  }
  out.index_active = indexed;
  out.index_ms = indexed ? mixer.ms_last : 0.;
  out.hit_count = 0;
  if (indexed) {
    const auto& h = mixer.last_hits()[query];
    float weights[FeatureIndex::K];
    FeatureIndex::normalized_weights(h, weights);
    for (int i = 0; i < h.n; ++i) {
      if (!std::isfinite(h.dist[i])) return;
      out.hit_ids[i] = h.id[i];
      out.hit_distances[i] = h.dist[i];
      out.hit_weights[i] = weights[i];
    }
    out.hit_count = uint32_t(h.n);
  }
  out.input_sample = window_start + frame * 160;
  out.source_sample = window_start + source_frame * 320;
  out.valid = 1;
}

}  // namespace rvcn::debug
