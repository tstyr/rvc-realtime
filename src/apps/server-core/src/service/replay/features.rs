use serde::Serialize;

const HOP: i64 = 3200; // approximately 200 ms between retained conditioning frames
const MAX_FRAMES: usize = 150;

#[derive(Serialize)]
pub struct ReplayFeatureFrame {
    pub sample: i64,
    pub source_sample: i64,
    pub input: Vec<f32>,
    pub mixed: Option<Vec<f32>>,
    pub protected: Option<Vec<f32>>,
    pub hits: Vec<(i64, f32, f32)>,
    pub index_ms: Option<f64>,
}

pub(super) struct FeatureTrace {
    sample_limit: i64,
    next: i64,
    available: bool,
    snapshot: rvcn::FeatureSnapshot,
    pub(super) frames: Vec<ReplayFeatureFrame>,
}

impl FeatureTrace {
    pub(super) fn new(audio_frames: usize, rate: u32) -> Self {
        Self {
            sample_limit: (audio_frames as i64 * 16000) / i64::from(rate),
            available: true,
            next: 0,
            snapshot: rvcn::FeatureSnapshot::default(),
            frames: Vec::new(),
        }
    }

    pub(super) fn collect(&mut self, engine: &rvcn::Engine) {
        if !self.available || self.frames.len() >= MAX_FRAMES {
            return;
        }
        if engine.feature_snapshot(&mut self.snapshot).is_err() {
            self.available = false;
            return;
        }
        let data = &self.snapshot;
        if data.valid == 0
            || data.input_sample < self.next
            || data.input_sample >= self.sample_limit
        {
            return;
        }
        let indexed = data.index_active != 0;
        self.frames.push(ReplayFeatureFrame {
            sample: data.input_sample,
            source_sample: data.source_sample,
            input: data.input.to_vec(),
            mixed: indexed.then(|| data.mixed.to_vec()),
            protected: indexed.then(|| data.protected_phone.to_vec()),
            hits: (0..(data.hit_count as usize).min(data.hit_ids.len()))
                .map(|i| (data.hit_ids[i], data.hit_distances[i], data.hit_weights[i]))
                .collect(),
            index_ms: indexed.then_some(data.index_ms),
        });
        self.next = data.input_sample + HOP;
    }
}
