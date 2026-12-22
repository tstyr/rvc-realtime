//! Fuse overlapping diagnostic windows on the 10 ms inference input grid during offline replay.
use serde::Serialize;

type Frame = (Option<f32>, Option<f32>, Option<i32>);
const INFERENCE_RATE: u32 = 16_000;
const HOP: i64 = 160;

#[derive(Serialize)]
pub struct ReplayF0Trace {
    pub schema_version: u32,
    pub kind: &'static str,
    pub sample_rate: u32,
    pub hop_samples: i64,
    pub wave_sample_rate: u32,
    pub input_frames: usize,
    pub output_frames: usize,
    pub latency_samples: usize,
    pub pitch_shift: f64,
    pub captured_chunks: usize,
    pub frames: Vec<Frame>,
}

pub(super) struct TraceBuilder {
    frames: Vec<Frame>,
    priority: Vec<(u8, u8)>,
    snapshot: rvcn::F0Snapshot,
    last_chunk: i64,
    captured_chunks: usize,
}

impl TraceBuilder {
    pub(super) fn new(input_frames: usize, rate: u32) -> Self {
        let frames = (input_frames * 100).div_ceil(rate as usize);
        Self {
            frames: vec![(None, None, None); frames],
            priority: vec![(0, 0); frames],
            snapshot: rvcn::F0Snapshot::default(),
            last_chunk: 0,
            captured_chunks: 0,
        }
    }

    pub(super) fn collect(&mut self, engine: &rvcn::Engine) {
        if engine.f0_snapshot(&mut self.snapshot).is_err()
            || self.snapshot.chunk() <= self.last_chunk
            || self.snapshot.sample_rate() != INFERENCE_RATE
            || i64::from(self.snapshot.hop_samples()) != HOP
            || self.snapshot.frames().is_empty()
        {
            return;
        }
        self.last_chunk = self.snapshot.chunk();
        self.captured_chunks += 1;
        for (offset, frame) in self.snapshot.frames().iter().enumerate() {
            let sample = offset as i64 * HOP;
            let input = self.snapshot.rmvpe_first_sample() + sample;
            let model = self.snapshot.conditioning_first_sample() + sample;
            let tail = model >= self.snapshot.synth_tail_first_sample();
            add(
                &mut self.frames,
                &mut self.priority,
                input,
                model,
                (frame.rmvpe_hz, frame.conditioning_hz, frame.coarse_pitch),
                tail,
            );
        }
    }

    pub(super) fn finish(
        self,
        wave_sample_rate: u32,
        input_frames: usize,
        latency_samples: usize,
        pitch_shift: f64,
    ) -> Option<ReplayF0Trace> {
        self.frames
            .iter()
            .any(|frame| frame.0.is_some() || frame.1.is_some())
            .then_some(ReplayF0Trace {
                schema_version: 1,
                kind: "replay_f0",
                sample_rate: INFERENCE_RATE,
                hop_samples: HOP,
                wave_sample_rate,
                input_frames,
                output_frames: input_frames + latency_samples,
                latency_samples,
                pitch_shift,
                captured_chunks: self.captured_chunks,
                frames: self.frames,
            })
    }
}

fn add(
    frames: &mut [Frame],
    priority: &mut [(u8, u8)],
    raw: i64,
    conditioning: i64,
    values: (f32, f32, i32),
    tail: bool,
) {
    let rank = if tail { 2 } else { 1 };
    // Negative positions are initial padding. Each series keeps its own sample position.
    let frame = |sample: i64| (sample >= 0 && sample % HOP == 0).then_some((sample / HOP) as usize);
    if let Some(i) = frame(raw).filter(|&i| i < frames.len() && rank >= priority[i].0) {
        frames[i].0 = Some(values.0);
        priority[i].0 = rank;
    }
    if let Some(i) = frame(conditioning).filter(|&i| i < frames.len() && rank >= priority[i].1) {
        frames[i].1 = Some(values.1);
        frames[i].2 = Some(values.2);
        priority[i].1 = rank;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_keeps_separate_coordinates_and_prefers_the_synthesis_tail() {
        let mut builder = TraceBuilder::new(1440, 48000);
        for (raw, condition, values, tail) in [
            (-160, 0, (120.0, 0.0, 1), false),
            (0, 160, (170.0, 340.0, 72), true),
            (0, 160, (180.0, 360.0, 73), false),
            (480, 480, (190.0, 380.0, 74), true),
            (161, 319, (200.0, 400.0, 75), true),
        ] {
            add(
                &mut builder.frames,
                &mut builder.priority,
                raw,
                condition,
                values,
                tail,
            );
        }
        let result = builder.finish(48000, 1440, 512, 12.0).unwrap();
        assert_eq!(result.output_frames, 1952);
        assert_eq!(
            result.frames,
            [
                (Some(170.), Some(0.), Some(1)),
                (None, Some(340.), Some(72)),
                (None, None, None),
            ]
        );
    }

    #[test]
    fn takes_only_real_input_grid_positions_and_reports_absent_trace() {
        assert_eq!(TraceBuilder::new(48001, 48000).frames.len(), 101);
        assert!(
            TraceBuilder::new(48000, 48000)
                .finish(48000, 48000, 1000, 0.0)
                .is_none()
        );
    }
}
