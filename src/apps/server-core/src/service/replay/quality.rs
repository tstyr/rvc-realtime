//! What the join and the index did, chunk by chunk, during an offline replay.
use serde::Serialize;

const HOP: i64 = 160;

/// One chunk: input sample (16 kHz) at its end, correlation at the join, its position (ms), and the time (ms) of the
/// whole chunk, the index search, the join, the loudness step and the sample-rate conversion.
#[derive(Serialize)]
pub struct ReplayChunk {
    pub sample: i64,
    pub sola_score: f32,
    pub sola_offset_ms: f32,
    pub total_ms: f64,
    pub index_ms: f64,
    pub sola_ms: f64,
    pub loudness_ms: f64,
    pub resample_ms: f64,
}

#[derive(Serialize)]
pub struct ReplayQualityTrace {
    pub schema_version: u32,
    pub hop_samples: i64,
    pub chunks: Vec<ReplayChunk>,
    /// Every 10 ms of the input: distance of the hits, confidence, share of the index, factor of protect.
    /// Empty when the index was not used, null where no chunk searched.
    pub index: Vec<Option<(f32, f32, f32, f32)>>,
}

pub(super) struct QualityTrace {
    limit: usize,
    block: i64,
    snapshot: rvcn::QualitySnapshot,
    last_chunk: i64,
    chunks: Vec<ReplayChunk>,
    index: Vec<Option<(f32, f32, f32, f32)>>,
}

impl QualityTrace {
    pub(super) fn new(input_frames: usize, rate: u32) -> Self {
        Self {
            limit: (input_frames * 100).div_ceil(rate as usize),
            block: 0,
            snapshot: rvcn::QualitySnapshot::default(),
            last_chunk: 0,
            chunks: Vec::new(),
            index: Vec::new(),
        }
    }

    pub(super) fn collect(&mut self, engine: &rvcn::Engine) {
        if engine.quality_snapshot(&mut self.snapshot).is_err()
            || self.snapshot.chunk() <= self.last_chunk
        {
            return;
        }
        self.last_chunk = self.snapshot.chunk();
        self.block = (engine.info().chunk_sec * 16_000.0).round() as i64;
        self.chunks.push(ReplayChunk {
            sample: self.last_chunk * self.block,
            sola_score: self.snapshot.sola_score(),
            sola_offset_ms: self.snapshot.sola_offset_ms(),
            total_ms: engine.times().total_ms,
            index_ms: engine.index_ms(),
            sola_ms: self.snapshot.sola_ms(),
            loudness_ms: self.snapshot.loudness_ms(),
            resample_ms: engine.resample_ms(),
        });
        let first = self.snapshot.first_sample();
        for (i, f) in self.snapshot.frames().iter().enumerate() {
            place(
                &mut self.index,
                self.limit,
                first + i as i64 * HOP,
                (
                    f.index_distance,
                    f.index_confidence,
                    f.index_ratio,
                    f.protect,
                ),
            );
        }
    }

    pub(super) fn finish(self) -> ReplayQualityTrace {
        ReplayQualityTrace {
            schema_version: 1,
            hop_samples: HOP,
            chunks: self.chunks,
            index: self.index,
        }
    }
}

/// Positions before the input (padding) and after it (flush) are dropped; a later window replaces an earlier one.
fn place<T: Copy>(frames: &mut Vec<Option<T>>, limit: usize, sample: i64, value: T) {
    if frames.is_empty() {
        frames.resize(limit, None);
    }
    if sample >= 0 && sample % HOP == 0 && ((sample / HOP) as usize) < limit {
        frames[(sample / HOP) as usize] = Some(value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_outside_the_input_are_dropped_and_later_windows_win() {
        let mut frames = Vec::new();
        for (sample, value) in [(-160, 1), (0, 2), (161, 3), (320, 4), (320, 5), (480, 6)] {
            place(&mut frames, 3, sample, value);
        }
        assert_eq!(frames, [Some(2), None, Some(5)]);
    }
}
