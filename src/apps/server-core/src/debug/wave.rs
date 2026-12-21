use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

pub const MAX_DEBUG_WAVE_SECONDS: usize = 10;

#[derive(Default)]
pub(crate) struct WaveCapture {
    active: AtomicBool,
    elapsed_ms: AtomicUsize,
    slot: Mutex<Option<WaveBuffers>>,
}

pub(crate) struct WaveMark {
    pub block: u64,
    pub generation: u64,
    pub session: Option<u64>,
    pub rates: (u32, u32),
    pub drops: (u64, u64),
}

struct WaveBuffers {
    generation: u64,
    session: Option<u64>,
    rates: (u32, u32),
    input: Vec<f32>,
    output: Vec<f32>,
    input_committed: usize,
    pending: Option<(u64, usize, usize)>,
    last: Option<(u64, (u64, u64))>,
    interrupted: bool,
}

impl WaveBuffers {
    fn complete(&self) -> bool {
        self.output.len() == MAX_DEBUG_WAVE_SECONDS * self.rates.1 as usize
    }
}

impl WaveCapture {
    pub(crate) fn arm(
        self: &Arc<Self>,
        rates: (u32, u32),
        generation: u64,
        session: Option<u64>,
    ) -> Option<DebugWaveProbe> {
        let valid = |rate: u32| (8_000..=192_000).contains(&rate) && rate.is_multiple_of(100);
        if !valid(rates.0) || !valid(rates.1) {
            return None;
        }
        let mut slot = self.slot.lock().unwrap();
        if slot.is_some() {
            return None;
        }
        *slot = Some(WaveBuffers {
            generation,
            session,
            rates,
            input: Vec::with_capacity(MAX_DEBUG_WAVE_SECONDS * rates.0 as usize),
            output: Vec::with_capacity(MAX_DEBUG_WAVE_SECONDS * rates.1 as usize),
            input_committed: 0,
            pending: None,
            last: None,
            interrupted: false,
        });
        self.elapsed_ms.store(0, Ordering::Relaxed);
        self.active.store(true, Ordering::Release);
        Some(DebugWaveProbe(self.clone()))
    }

    pub(crate) fn enabled(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub(crate) fn begin(&self, mark: &WaveMark, input: &[f32]) -> bool {
        let Ok(mut slot) = self.slot.try_lock() else {
            return false;
        };
        let Some(wave) = slot.as_mut() else {
            return false;
        };
        if wave.interrupted || wave.complete() {
            return false;
        }
        let in_hop = wave.rates.0 as usize / 100;
        let out_hop = wave.rates.1 as usize / 100;
        if mark.generation != wave.generation
            || mark.session != wave.session
            || mark.rates != wave.rates
            || wave.pending.is_some()
            || wave
                .last
                .is_some_and(|(block, drops)| mark.block != block + 1 || mark.drops != drops)
            || input.is_empty()
            || !input.len().is_multiple_of(in_hop)
        {
            wave.interrupted = true;
            self.elapsed_ms.store(usize::MAX, Ordering::Relaxed);
            return false;
        }
        let max_input = MAX_DEBUG_WAVE_SECONDS * wave.rates.0 as usize;
        let count = input.len().min(max_input - wave.input_committed);
        wave.input.extend_from_slice(&input[..count]);
        wave.pending = Some((
            mark.block,
            input.len() / in_hop * out_hop,
            count / in_hop * out_hop,
        ));
        true
    }

    pub(crate) fn finish(&self, mark: &WaveMark, output: &[f32]) {
        let Ok(mut slot) = self.slot.try_lock() else {
            return;
        };
        let Some(wave) = slot.as_mut() else { return };
        let Some((block, expected, count)) = wave.pending.take() else {
            return;
        };
        if block != mark.block || output.len() != expected {
            wave.interrupted = true;
            self.elapsed_ms.store(usize::MAX, Ordering::Relaxed);
            return;
        }
        wave.output.extend_from_slice(&output[..count]);
        wave.input_committed = wave.input.len();
        wave.last = Some((mark.block, mark.drops));
        self.elapsed_ms.store(
            wave.input_committed * 1000 / wave.rates.0 as usize,
            Ordering::Relaxed,
        );
    }
}

pub struct DebugWaveProbe(Arc<WaveCapture>);

pub enum DebugWaveState {
    Recording { elapsed_ms: usize },
    Complete,
    Interrupted,
}

impl DebugWaveProbe {
    pub fn progress(&self) -> DebugWaveState {
        match self.0.elapsed_ms.load(Ordering::Relaxed) {
            usize::MAX => DebugWaveState::Interrupted,
            elapsed_ms if elapsed_ms == MAX_DEBUG_WAVE_SECONDS * 1000 => DebugWaveState::Complete,
            elapsed_ms => DebugWaveState::Recording { elapsed_ms },
        }
    }

    pub fn take(self) -> Option<(Vec<f32>, Vec<f32>)> {
        let mut slot = self.0.slot.lock().unwrap();
        let wave = slot.as_mut()?;
        if wave.interrupted || wave.output.is_empty() {
            return None;
        }
        wave.input.truncate(wave.input_committed);
        wave.interrupted = true;
        Some((
            std::mem::take(&mut wave.input),
            std::mem::take(&mut wave.output),
        ))
    }
}

impl Drop for DebugWaveProbe {
    fn drop(&mut self) {
        let mut slot = self.0.slot.lock().unwrap();
        self.0.active.store(false, Ordering::Relaxed);
        *slot = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(block: u64) -> WaveMark {
        WaveMark {
            block,
            generation: 5,
            session: Some(7),
            rates: (8000, 16000),
            drops: (0, 0),
        }
    }

    #[test]
    fn commits_only_paired_blocks_and_releases_on_stop() {
        let capture = Arc::new(WaveCapture::default());
        let probe = capture.arm((8000, 16000), 5, Some(7)).unwrap();
        assert!(capture.arm((8000, 16000), 5, Some(7)).is_none());
        assert!(capture.begin(&mark(10), &[0.25; 80]));
        capture.finish(&mark(10), &[0.5; 160]);
        assert!(matches!(
            probe.progress(),
            DebugWaveState::Recording { elapsed_ms: 10 }
        ));
        assert!(capture.begin(&mark(11), &[0.75; 80]));
        assert_eq!(probe.take(), Some((vec![0.25; 80], vec![0.5; 160])));
        assert!(!capture.enabled());
        assert!(capture.arm((8000, 16000), 5, Some(8)).is_some());
    }

    #[test]
    fn rejects_gaps_and_stream_changes_before_export() {
        let capture = Arc::new(WaveCapture::default());
        for next in [
            mark(12),
            WaveMark {
                drops: (1, 0),
                ..mark(11)
            },
            WaveMark {
                generation: 6,
                ..mark(11)
            },
        ] {
            let probe = capture.arm((8000, 16000), 5, Some(7)).unwrap();
            assert!(capture.begin(&mark(10), &[0.25; 80]));
            capture.finish(&mark(10), &[0.5; 160]);
            assert!(!capture.begin(&next, &[0.25; 80]));
            assert!(matches!(probe.progress(), DebugWaveState::Interrupted));
            assert!(probe.take().is_none());
        }
    }

    #[test]
    fn trims_the_last_pair_to_the_same_duration_at_each_rate() {
        let capture = Arc::new(WaveCapture::default());
        let probe = capture.arm((8000, 16000), 5, Some(7)).unwrap();
        let input = vec![0.25; 12_000];
        let output = vec![0.5; 24_000];
        for block in 0..7 {
            assert!(capture.begin(&mark(block), &input));
            capture.finish(&mark(block), &output);
        }
        assert!(matches!(probe.progress(), DebugWaveState::Complete));
        assert!(!capture.begin(&mark(7), &input));
        let (input, output) = probe.take().unwrap();
        assert_eq!(input.len(), 80_000);
        assert_eq!(output.len(), 160_000);
    }
}
