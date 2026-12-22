//! Formant shift: warp a smoothed log-magnitude envelope while retaining STFT phase.
use std::f64::consts::PI;

#[derive(Clone, Copy, Default)]
struct Complex {
    real: f64,
    imaginary: f64,
}

struct Fft {
    reverse: Vec<usize>,
    roots: Vec<Complex>,
}

impl Fft {
    fn new(n: usize) -> Self {
        let reverse = (0..n)
            .map(|i| i.reverse_bits() >> (usize::BITS - n.trailing_zeros()))
            .collect();
        let roots = (0..n / 2)
            .map(|i| {
                let (sin, cos) = (-2.0 * PI * i as f64 / n as f64).sin_cos();
                Complex {
                    real: cos,
                    imaginary: sin,
                }
            })
            .collect();
        Self { reverse, roots }
    }

    fn transform(&self, data: &mut [Complex], inverse: bool) {
        let n = data.len();
        for (i, &j) in self.reverse.iter().enumerate() {
            if i < j {
                data.swap(i, j);
            }
        }
        let sign = if inverse { -1.0 } else { 1.0 };
        let mut length = 2;
        while length <= n {
            let half = length / 2;
            for block in data.chunks_exact_mut(length) {
                for i in 0..half {
                    let a = block[i];
                    let b = block[i + half];
                    let w = self.roots[i * (n / length)];
                    let real = b.real * w.real - b.imaginary * w.imaginary * sign;
                    let imaginary = b.imaginary * w.real + b.real * w.imaginary * sign;
                    block[i] = Complex {
                        real: a.real + real,
                        imaginary: a.imaginary + imaginary,
                    };
                    block[i + half] = Complex {
                        real: a.real - real,
                        imaginary: a.imaginary - imaginary,
                    };
                }
            }
            length *= 2;
        }
        if inverse {
            for c in data {
                c.real /= n as f64;
                c.imaginary /= n as f64;
            }
        }
    }
}

fn window_size(rate: u32) -> usize {
    ((rate as usize * 24).div_ceil(1000)).next_power_of_two()
}

struct WindowWarp {
    rate: u32,
    fft: Fft,
    window: Vec<f64>,
    spectrum: Vec<Complex>,
    envelope: Vec<Complex>,
}

impl WindowWarp {
    fn new(rate: u32) -> Self {
        let n = window_size(rate);
        Self {
            rate,
            fft: Fft::new(n),
            window: (0..n)
                .map(|i| (PI * (i as f64 + 0.5) / n as f64).sin())
                .collect(),
            spectrum: vec![Complex::default(); n],
            envelope: vec![Complex::default(); n],
        }
    }

    fn frame(
        &mut self,
        mut sample: impl FnMut(usize) -> f32,
        semitones: f64,
        observe: bool,
        mut accumulate: impl FnMut(usize, f32, f32),
    ) -> Option<f64> {
        let Self {
            rate,
            fft,
            window,
            spectrum,
            envelope,
        } = self;
        let n = window.len();
        let half = n / 2;
        let mut active = false;
        for (i, entry) in spectrum.iter_mut().enumerate() {
            let raw = sample(i);
            active |= raw.abs() >= 1e-6;
            *entry = Complex {
                real: f64::from(raw) * window[i],
                imaginary: 0.0,
            };
        }
        let mut observation = None;
        if active && (semitones.abs() > 1e-9 || observe) {
            let ratio = 2_f64.powf(semitones / 12.0);
            let cutoff = (*rate as usize / 440).max(1).min(half - 1);
            let gain_limit = 12.0_f64 * 10.0_f64.ln() / 20.0;
            fft.transform(spectrum, false);
            for (out, bin) in envelope.iter_mut().zip(spectrum.iter()) {
                *out = Complex {
                    real: bin.real.hypot(bin.imaginary).max(1e-8).ln(),
                    imaginary: 0.0,
                };
            }
            fft.transform(envelope, true);
            for (i, c) in envelope.iter_mut().enumerate() {
                let q = i.min(n - i);
                if q > cutoff {
                    *c = Complex::default();
                } else {
                    let weight = 0.5 + 0.5 * (PI * q as f64 / (cutoff + 1) as f64).cos();
                    c.real *= weight;
                    c.imaginary *= weight;
                }
            }
            fft.transform(envelope, false);
            if observe {
                let step = f64::from(*rate) / n as f64;
                let first = (350.0 / step).ceil() as usize;
                let last = (2600.0 / step).floor() as usize;
                let mut weighted = 0.0;
                let mut total = 0.0;
                for (i, bin) in envelope.iter().enumerate().take(last + 1).skip(first) {
                    let weight = bin.real.exp();
                    weighted += i as f64 * step * weight;
                    total += weight;
                }
                if total > 1e-6 {
                    observation = Some(weighted / total);
                }
            }
            let nyquist = f64::from(*rate) / 2.0;
            for (i, bin) in spectrum.iter_mut().enumerate() {
                let bin_index = i.min(n - i);
                let source = (bin_index as f64 / ratio).min(half as f64);
                let lo = source.floor() as usize;
                let weight = source - lo as f64;
                let target =
                    envelope[lo].real * (1.0 - weight) + envelope[(lo + 1).min(half)].real * weight;
                let hz = bin_index as f64 * nyquist / half as f64;
                let fade = ((hz - 70.0) / 130.0).clamp(0.0, 1.0)
                    * ((nyquist.min(8000.0) - hz) / 800.0).clamp(0.0, 1.0);
                let gain = ((target - envelope[bin_index].real).clamp(-gain_limit, gain_limit)
                    * fade)
                    .exp();
                bin.real *= gain;
                bin.imaginary *= gain;
            }
            fft.transform(spectrum, true);
        }
        for (i, bin) in spectrum.iter().enumerate() {
            accumulate(
                i,
                (bin.real * window[i]) as f32,
                (window[i] * window[i]) as f32,
            );
        }
        observation
    }
}

/// Centered, square-root Hann overlap-add, with zero padding at both boundaries.
pub(super) fn warp(
    input: &[f32],
    rate: u32,
    semitones: f64,
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<f32>> {
    if semitones == 0.0 {
        return Some(input.to_vec());
    }
    let mut warp = WindowWarp::new(rate);
    let n = warp.window.len();
    let mut output = vec![0.0_f32; input.len()];
    let mut weights = vec![0.0_f32; input.len()];
    for center in (0..input.len().saturating_add(n / 2)).step_by(n / 4) {
        if cancelled() {
            return None;
        }
        let start = center as isize - (n / 2) as isize;
        warp.frame(
            |i| {
                input
                    .get((start + i as isize) as usize)
                    .copied()
                    .unwrap_or(0.0)
            },
            semitones,
            false,
            |i, next, weight| {
                let j = (start + i as isize) as usize;
                if j < output.len() {
                    output[j] += next;
                    weights[j] += weight;
                }
            },
        );
    }
    for (i, value) in output.iter_mut().enumerate() {
        *value = if weights[i] > 0.0 {
            *value / weights[i]
        } else {
            input[i]
        };
        if !value.is_finite() {
            return None;
        }
    }
    Some(output)
}

pub(super) fn delay_sec(rate: u32) -> f64 {
    (window_size(rate) - 1) as f64 / f64::from(rate)
}

pub(super) fn stable_voicing(engine: &rvcn::Engine) -> bool {
    let mut snapshot = rvcn::F0Snapshot::default();
    if engine.f0_snapshot(&mut snapshot).is_err() {
        return false;
    }
    let frames = snapshot.frames();
    let tail = &frames[frames.len().saturating_sub(12)..];
    let mut voiced = 0;
    let mut low = f32::INFINITY;
    let mut high = 0.0_f32;
    for frame in tail {
        let f = frame.rmvpe_hz;
        if (60.0..=650.0).contains(&f) {
            low = low.min(f);
            high = high.max(f);
            voiced += 1;
        }
    }
    voiced >= 6 && voiced * 4 >= tail.len() * 3 && high <= low * 1.35
}

/// Two lanes with identical fixed delay. A frame is analyzed exactly once as its last sample arrives.
pub(super) struct LiveFormant {
    warp: WindowWarp,
    raw: Vec<f32>,
    sum: Vec<f32>,
    weights: Vec<f32>,
    delayed: Vec<f32>,
    processed: Vec<f32>,
    pub received: u64,
    current: f64,
    correction: f64,
    reference: Option<f64>,
    observation_sum: f64,
    observation_frames: u32,
    next_adaptation: u64,
}

impl LiveFormant {
    pub fn new(rate: u32, block: usize) -> Self {
        let n = window_size(rate);
        Self {
            warp: WindowWarp::new(rate),
            raw: vec![0.0; n],
            sum: vec![0.0; n],
            weights: vec![0.0; n],
            delayed: vec![0.0; block],
            processed: vec![0.0; block],
            received: 0,
            current: 0.0,
            correction: 0.0,
            reference: None,
            observation_sum: 0.0,
            observation_frames: 0,
            next_adaptation: u64::from(rate) * 2,
        }
    }

    pub fn shift(&self) -> f64 {
        self.current
    }

    pub fn process(
        &mut self,
        input: &[f32],
        shift: f64,
        adaptive: bool,
        healthy: bool,
        voiced: bool,
    ) -> (&[f32], &[f32]) {
        let n = self.raw.len();
        let mask = n - 1;
        let hop = n / 4;
        let observe = adaptive && healthy && voiced;
        if !adaptive || !healthy {
            self.correction = 0.0;
            self.observation_sum = 0.0;
            self.observation_frames = 0;
        }
        for (i, &sample) in input.iter().enumerate() {
            let now = self.received + 1;
            self.raw[(self.received as usize) & mask] =
                if sample.is_finite() { sample } else { 0.0 };
            self.received = now;
            if now % hop as u64 == 0 && now >= (n / 2) as u64 {
                let start = now as i64 - n as i64;
                let target = if healthy {
                    (shift + self.correction).clamp(-3.0, 3.0)
                } else {
                    0.0
                };
                let movement = 0.8 * hop as f64 / f64::from(self.warp.rate);
                self.current += (target - self.current).clamp(-movement, movement);
                let raw = &self.raw;
                let sum = &mut self.sum;
                let weights = &mut self.weights;
                let spectral_center = self.warp.frame(
                    |j| {
                        let at = start + j as i64;
                        if at < 0 { 0.0 } else { raw[at as usize & mask] }
                    },
                    self.current,
                    observe,
                    |j, value, weight| {
                        let at = start + j as i64;
                        if at >= 0 {
                            let index = at as usize & mask;
                            sum[index] += value;
                            weights[index] += weight;
                        }
                    },
                );
                if let Some(center) = spectral_center {
                    self.observation_sum += center;
                    self.observation_frames += 1;
                }
                if now >= self.next_adaptation {
                    if self.observation_frames >= self.warp.rate / (2 * hop as u32) {
                        let spectrum = self.observation_sum / f64::from(self.observation_frames);
                        let reference = *self.reference.get_or_insert(spectrum);
                        let correction = (12.0 * (reference / spectrum).log2()).clamp(-0.3, 0.3);
                        if (correction - self.correction).abs() > 0.08 {
                            self.correction = correction;
                        }
                    }
                    self.observation_sum = 0.0;
                    self.observation_frames = 0;
                    self.next_adaptation = now + 2 * u64::from(self.warp.rate);
                }
            }
            let (raw, processed) = if now >= n as u64 {
                let index = (now as usize - n) & mask;
                let raw = self.raw[index];
                let sum = std::mem::take(&mut self.sum[index]);
                let weight = std::mem::take(&mut self.weights[index]);
                let candidate = sum / weight;
                (
                    raw,
                    if candidate.is_finite() {
                        candidate
                    } else {
                        raw
                    },
                )
            } else {
                (0.0, 0.0)
            };
            self.delayed[i] = raw;
            self.processed[i] = processed;
        }
        (&self.delayed[..input.len()], &self.processed[..input.len()])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn amplitude(wave: &[f32], hz: f64) -> f64 {
        let (sin, cos) = wave.iter().enumerate().fold((0.0, 0.0), |(s, c), (i, &x)| {
            let (y, z) = (2.0 * PI * hz * i as f64 / 16000.0).sin_cos();
            (s + f64::from(x) * y, c + f64::from(x) * z)
        });
        sin.hypot(cos) / wave.len() as f64
    }

    #[test]
    fn envelope_moves_without_changing_length_or_spacing() {
        let wave: Vec<_> = (0..16_000)
            .map(|i| {
                (1..22)
                    .map(|harmonic| {
                        let hz = f64::from(harmonic) * 160.0;
                        let envelope = 0.05 + 0.13 * (-((hz - 1200.0) / 310.0).powi(2)).exp();
                        envelope * (2.0 * PI * hz * i as f64 / 16000.0).sin()
                    })
                    .sum::<f64>() as f32
                    / 3.0
            })
            .collect();
        assert_eq!(warp(&wave, 16000, 0.0, &|| false).unwrap(), wave);
        let up = warp(&wave, 16000, 3.0, &|| false).unwrap();
        assert_eq!(up.len(), wave.len());
        let stable = &up[3200..12800];
        let source = &wave[3200..12800];
        assert!(
            amplitude(stable, 1440.) / amplitude(stable, 1120.)
                > amplitude(source, 1440.) / amplitude(source, 1120.) * 1.3
        );
        assert!(amplitude(stable, 160.) > 30. * amplitude(stable, 177.));
        let zeros = vec![0.; 1003];
        assert_eq!(warp(&zeros, 16000, -3., &|| false).unwrap(), zeros);
        assert!(warp(&wave, 16000, -3., &|| true).is_none());
    }

    #[test]
    fn live_lanes_have_equal_delay_at_arbitrary_block_boundaries() {
        let input: Vec<f32> = (0..8000)
            .map(|i| (2.0 * PI * 180.0 * i as f64 / 16_000.0).sin() as f32)
            .collect();
        let mut stream = LiveFormant::new(16000, 173);
        let delay = window_size(16000) - 1;
        for (block, samples) in input.chunks(173).enumerate() {
            let (raw, features) = stream.process(samples, 0.0, false, true, false);
            for (i, (&a, &b)) in raw.iter().zip(features).enumerate() {
                let pos = block * 173 + i;
                let expected = pos.checked_sub(delay).map_or(0.0, |j| input[j]);
                assert_eq!(a, expected);
                assert!((a - b).abs() < 2e-7);
            }
        }
    }

    #[test]
    fn live_shift_ramps_and_returns_to_zero_under_load() {
        let mut stream = LiveFormant::new(16000, 320);
        let silent = [0.0; 320];
        let mut previous = stream.shift();
        for _ in 0..80 {
            let _ = stream.process(&silent, 3.0, true, true, false);
            let step = stream.shift() - previous;
            assert!((0.0..=0.02).contains(&step));
            previous = stream.shift();
        }
        assert!((1.26..=1.29).contains(&stream.shift()));
        for _ in 0..80 {
            let _ = stream.process(&silent, 3.0, true, false, false);
        }
        assert!(stream.shift() < 1e-9);
        assert_eq!(stream.correction, 0.0);
    }
}
