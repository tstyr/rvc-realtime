use super::DebugContext;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU8, Ordering},
};

pub const LIVE_WAVE: u8 = 1;
pub const LIVE_SPECTRUM: u8 = 2;
pub const LIVE_FEATURE: u8 = 4;
const WAVE_BINS: usize = 192;
const MAX_PCM: usize = 4_800;

#[derive(Clone)]
pub struct DiagnosticLane {
    pub rate: u32,
    pub frames: usize,
    pub clips: usize,
    envelope: [[f32; 2]; WAVE_BINS],
    pcm: [f32; MAX_PCM],
    bins: usize,
    samples: usize,
}

impl Default for DiagnosticLane {
    fn default() -> Self {
        Self {
            rate: 0,
            frames: 0,
            clips: 0,
            envelope: [[0.0; 2]; WAVE_BINS],
            pcm: [0.0; MAX_PCM],
            bins: 0,
            samples: 0,
        }
    }
}

impl DiagnosticLane {
    fn sample(&mut self, rate: u32, input: &[f32], request: u8) {
        self.rate = rate;
        self.frames = input.len();
        self.clips = 0;
        self.bins = if request & LIVE_WAVE != 0 {
            input.len().min(WAVE_BINS)
        } else {
            0
        };
        for bin in 0..self.bins {
            let from = bin * input.len() / self.bins;
            let until = (bin + 1) * input.len() / self.bins;
            let mut peak = [f32::INFINITY, f32::NEG_INFINITY];
            for &v in &input[from..until] {
                let v = if v.is_finite() { v } else { 0.0 };
                self.clips += usize::from(v.abs() >= 1.0);
                peak[0] = peak[0].min(v);
                peak[1] = peak[1].max(v);
            }
            self.envelope[bin] = peak;
        }
        self.samples = if request & LIVE_SPECTRUM != 0 {
            ((rate as usize + 20) / 40).min(input.len()).min(MAX_PCM)
        } else {
            0
        };
        for (out, &v) in self.pcm[..self.samples]
            .iter_mut()
            .zip(&input[input.len() - self.samples..])
        {
            *out = if v.is_finite() {
                v.clamp(-1.0, 1.0)
            } else {
                0.0
            };
        }
    }

    pub fn envelope(&self) -> &[[f32; 2]] {
        &self.envelope[..self.bins]
    }
    pub fn pcm(&self) -> &[f32] {
        &self.pcm[..self.samples]
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct LiveMark {
    pub generation: u64,
    pub session: Option<u64>,
    pub block: u64,
}

pub struct DiagnosticSample {
    pub block: u64,
    pub input: DiagnosticLane,
    pub output: DiagnosticLane,
    pub feature: Option<rvcn::FeatureSnapshot>,
}

#[derive(Default)]
struct Latest {
    mark: LiveMark,
    request: u8,
    complete: bool,
    input: DiagnosticLane,
    output: DiagnosticLane,
    feature: rvcn::FeatureSnapshot,
}

/// One request and one overwrite-only block. The conversion thread never waits.
#[derive(Default)]
pub(crate) struct LiveCapture {
    active: AtomicBool,
    request: AtomicU8,
    latest: Mutex<Latest>,
}

impl LiveCapture {
    pub(crate) fn subscribe(self: &Arc<Self>) -> Option<DebugLiveProbe> {
        self.active
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .ok()?;
        self.latest.lock().unwrap().complete = false;
        Some(DebugLiveProbe(self.clone()))
    }

    pub(crate) fn request_for_block(&self) -> u8 {
        if self.request.load(Ordering::Relaxed) == 0 {
            0
        } else {
            self.request.swap(0, Ordering::Relaxed)
        }
    }

    pub(crate) fn begin(&self, mark: LiveMark, request: u8, rate: u32, pcm: &[f32]) -> bool {
        let Ok(mut latest) = self.latest.try_lock() else {
            return false;
        };
        latest.mark = mark;
        latest.request = request;
        latest.complete = false;
        latest.input.sample(rate, pcm, request);
        true
    }

    pub(crate) fn finish(
        &self,
        mark: LiveMark,
        rate: u32,
        pcm: &[f32],
        engine: Option<&rvcn::Engine>,
    ) {
        let Ok(mut latest) = self.latest.try_lock() else {
            return;
        };
        if latest.mark != mark || latest.complete {
            return;
        }
        let request = latest.request;
        latest.output.sample(rate, pcm, request);
        latest.feature.valid = 0;
        if request & LIVE_FEATURE != 0
            && let Some(engine) = engine
        {
            let _ = engine.feature_snapshot(&mut latest.feature);
        }
        latest.complete = true;
    }
}

pub struct DebugLiveProbe(Arc<LiveCapture>);

impl DebugLiveProbe {
    pub fn request(&self, mask: u8) {
        if mask == 0 {
            self.0.request.store(0, Ordering::Relaxed);
        } else {
            self.0.request.fetch_or(
                mask & (LIVE_WAVE | LIVE_SPECTRUM | LIVE_FEATURE),
                Ordering::Relaxed,
            );
        }
    }

    pub fn read(&self, context: &DebugContext, mask: u8) -> Option<DiagnosticSample> {
        let mut latest = self.0.latest.lock().unwrap();
        if !latest.complete
            || latest.mark.generation != context.generation
            || latest.mark.session != context.audio_session
            || latest.mark.block <= context.first_block
        {
            return None;
        }
        latest.complete = false;
        let feature = (latest.feature.valid != 0 && mask & LIVE_FEATURE != 0)
            .then(|| std::mem::take(&mut latest.feature));
        Some(DiagnosticSample {
            block: latest.mark.block,
            input: latest.input.clone(),
            output: latest.output.clone(),
            feature,
        })
    }
}

impl Drop for DebugLiveProbe {
    fn drop(&mut self) {
        self.0.request.store(0, Ordering::Relaxed);
        self.0.active.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bins_preserve_extrema_and_pcm_is_bounded() {
        let mut lane = DiagnosticLane::default();
        let mut block = vec![0.25; 40_000];
        block[1] = -1.0;
        block[2] = 1.1;
        lane.sample(192_000, &block, LIVE_WAVE | LIVE_SPECTRUM);
        assert_eq!(lane.envelope()[0], [-1.0, 1.1]);
        assert_eq!(lane.clips, 2);
        assert_eq!(lane.pcm().len(), MAX_PCM);
        lane.sample(48_000, &block, LIVE_SPECTRUM);
        assert!(lane.envelope().is_empty());
        assert_eq!(lane.pcm().len(), 1200);
    }
}
