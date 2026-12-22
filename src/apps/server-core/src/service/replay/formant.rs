//! Offline formant shift: warp a smoothed log-magnitude envelope while retaining STFT phase.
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

/// Centered, square-root Hann overlap-add, with zero padding at the file boundaries.
/// Smoothing in the cepstrum leaves harmonic spacing in the residual part of the spectrum.
pub(super) fn warp(
    input: &[f32],
    rate: u32,
    semitones: f64,
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<f32>> {
    if semitones == 0.0 {
        return Some(input.to_vec());
    }
    let n = ((rate as usize * 24).div_ceil(1000)).next_power_of_two();
    let hop = n / 4;
    let half = n / 2;
    let ratio = 2_f64.powf(semitones / 12.0);
    let fft = Fft::new(n);
    let window: Vec<_> = (0..n)
        .map(|i| (PI * (i as f64 + 0.5) / n as f64).sin())
        .collect();
    let mut spectrum = vec![Complex::default(); n];
    let mut envelope = spectrum.clone();
    let mut output = vec![0.0_f32; input.len()];
    let mut weights = vec![0.0_f32; input.len()];
    let cutoff = (rate as usize / 440).max(1).min(half - 1);
    let gain_limit = 12.0_f64 * 10.0_f64.ln() / 20.0;
    for center in (0..input.len().saturating_add(half)).step_by(hop) {
        if cancelled() {
            return None;
        }
        let mut active = false;
        let start = center as isize - half as isize;
        for (i, entry) in spectrum.iter_mut().enumerate() {
            let raw = input
                .get((start + i as isize) as usize)
                .copied()
                .unwrap_or(0.0);
            active |= raw.abs() >= 1e-6;
            *entry = Complex {
                real: f64::from(raw) * window[i],
                imaginary: 0.0,
            };
        }
        if active {
            fft.transform(&mut spectrum, false);
            for (out, bin) in envelope.iter_mut().zip(&spectrum) {
                *out = Complex {
                    real: bin.real.hypot(bin.imaginary).max(1e-8).ln(),
                    imaginary: 0.0,
                };
            }
            fft.transform(&mut envelope, true);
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
            fft.transform(&mut envelope, false);
            let nyquist = rate as f64 / 2.0;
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
            fft.transform(&mut spectrum, true);
        }
        for (i, bin) in spectrum.iter().enumerate() {
            let j = (start + i as isize) as usize;
            if j < output.len() {
                output[j] += (bin.real * window[i]) as f32;
                weights[j] += (window[i] * window[i]) as f32;
            }
        }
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
}
