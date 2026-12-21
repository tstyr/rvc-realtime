//! ノイズゲート (変換スレッドで使う。音声コールバックでは使わない)。
//!
//! 話していない間の小さな雑音 (マイクの自己雑音、ファン、電源のハム) をそのまま変換すると、RMVPE がその一部を有声と
//! 判定し、窓の中の無声フレームがその F0 で埋められる (公式と同じ補間)。合成器はほぼ一定の低い F0 で鳴り続け、
//! バイクのエンジンのような音になる。公式のリアルタイム GUI は推論の前に、しきい値未満の入力を 0 にしている
//! (`threhold`)。ここではそれを、ゲインの傾斜と保持時間つきで行う。
//!
//! - **入力側**: 10 ms ごとに RMS (dBFS) を測る。しきい値以上なら開き、保持時間 ([`HOLD_MS`]) のあいだは開いたまま。
//!   その後は [`RELEASE_MS`] かけて 0 へ絞る。開くときは [`ATTACK_MS`] で戻す。判定は区間の音を見てから
//!   その区間に掛けるので、発声の頭は欠けない (チャンクの中だけの先読みで、遅延は増えない)。
//! - **出力側**: 入力を 0 にしても、モデルは文脈 (context) に残った音や雑音のような出力を少し出しうる。入力が
//!   「エンジンの遅延 + 文脈 + 1 チャンク」より長く閉じたままなら、出力も [`OUT_FADE_MS`] かけて消す。
//!   入力が開いたら、すぐ戻す (出力は入力より遅れるので、声の頭より先に戻る)。
//!
//! 確保はしない。状態はブロックをまたいで持ち、レートが変わったとき・経路やクライアントが替わったときに消す。
pub const HOLD_MS: u32 = 250;
pub const ATTACK_MS: f32 = 2.0;
pub const RELEASE_MS: f32 = 30.0;
pub const OUT_FADE_MS: f32 = 20.0;
pub const OUT_RISE_MS: f32 = 5.0;
/// 判定の区間 (10 ms)。
const HOP_MS: u32 = 10;

#[derive(Clone, Debug)]
pub struct NoiseGate {
    in_rate: u32,
    out_rate: u32,
    /// 入力の判定の結果 (保持時間を含む)。
    open: bool,
    hold_left_ms: u32,
    /// 入力のゲインが 0 のまま続いた時間。
    closed_ms: u32,
    in_gain: f32,
    out_gain: f32,
}

impl Default for NoiseGate {
    fn default() -> Self {
        NoiseGate {
            in_rate: 0,
            out_rate: 0,
            open: true,
            hold_left_ms: 0,
            closed_ms: 0,
            in_gain: 1.0,
            out_gain: 1.0,
        }
    }
}

/// RMS (dBFS)。無音は -120。
pub fn rms_db(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return -120.0;
    }
    let sum: f64 = samples.iter().map(|&x| (x as f64) * (x as f64)).sum();
    let mean = sum / samples.len() as f64;
    if mean <= 1e-12 {
        -120.0
    } else {
        (10.0 * mean.log10()) as f32
    }
}

fn ramp(gain: &mut f32, target: f32, step: f32, samples: &mut [f32]) {
    for v in samples.iter_mut() {
        if *gain < target {
            *gain = (*gain + step).min(target);
        } else if *gain > target {
            *gain = (*gain - step).max(target);
        }
        *v *= *gain;
    }
}

fn step(rate: u32, ms: f32) -> f32 {
    1.0 / (rate as f32 * ms / 1000.0).max(1.0)
}

impl NoiseGate {
    /// 開いた状態に戻す (経路・クライアント・レートが替わったとき)。
    pub fn reset(&mut self) {
        *self = NoiseGate {
            in_rate: self.in_rate,
            out_rate: self.out_rate,
            ..NoiseGate::default()
        };
    }

    /// レートを合わせる。変わったら状態を消す。
    pub fn set_rates(&mut self, in_rate: u32, out_rate: u32) {
        if (in_rate, out_rate) != (self.in_rate, self.out_rate) {
            self.in_rate = in_rate;
            self.out_rate = out_rate;
            self.reset();
        }
    }

    /// 入力の判定 (保持時間を含む)。無効の間は true。
    pub fn is_open(&self) -> bool {
        self.open
    }

    /// 入力 1 ブロック (入力レート) に掛ける。`threshold_db`: None = 無効 (ゲインを 1 へ戻すだけ)。
    pub fn process_input(&mut self, samples: &mut [f32], threshold_db: Option<f32>) {
        if self.in_rate == 0 {
            return;
        }
        let Some(threshold) = threshold_db else {
            self.open = true;
            self.hold_left_ms = 0;
            self.closed_ms = 0;
            if self.in_gain < 1.0 {
                ramp(
                    &mut self.in_gain,
                    1.0,
                    step(self.in_rate, ATTACK_MS),
                    samples,
                );
            }
            return;
        };
        let hop = (self.in_rate * HOP_MS / 1000).max(1) as usize;
        let (attack, release) = (
            step(self.in_rate, ATTACK_MS),
            step(self.in_rate, RELEASE_MS),
        );
        for piece in samples.chunks_mut(hop) {
            let piece_ms = (piece.len() as u64 * 1000 / self.in_rate as u64) as u32;
            if rms_db(piece) >= threshold {
                self.open = true;
                self.hold_left_ms = HOLD_MS;
            } else if self.hold_left_ms > 0 {
                self.hold_left_ms = self.hold_left_ms.saturating_sub(piece_ms);
            } else {
                self.open = false;
            }
            if self.open {
                ramp(&mut self.in_gain, 1.0, attack, piece);
            } else {
                ramp(&mut self.in_gain, 0.0, release, piece);
            }
            if self.in_gain == 0.0 {
                self.closed_ms = self.closed_ms.saturating_add(piece_ms);
            } else {
                self.closed_ms = 0;
            }
        }
    }

    /// 出力 1 ブロック (出力レート) に掛ける。`mute_after_ms`: 入力がこれより長く閉じていたら出力も消す。
    pub fn process_output(&mut self, samples: &mut [f32], mute_after_ms: u32) {
        if self.out_rate == 0 {
            return;
        }
        let mute = self.closed_ms > 0 && self.closed_ms >= mute_after_ms;
        if mute {
            ramp(
                &mut self.out_gain,
                0.0,
                step(self.out_rate, OUT_FADE_MS),
                samples,
            );
        } else if self.out_gain < 1.0 {
            ramp(
                &mut self.out_gain,
                1.0,
                step(self.out_rate, OUT_RISE_MS),
                samples,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;
    const BLOCK: usize = 3840; // 80 ms

    fn tone(level_db: f32, n: usize) -> Vec<f32> {
        // 正弦波の RMS = 振幅 / √2
        let amp = 10f32.powf(level_db / 20.0) * std::f32::consts::SQRT_2;
        (0..n)
            .map(|i| amp * (i as f32 * 2.0 * std::f32::consts::PI * 220.0 / RATE as f32).sin())
            .collect()
    }

    fn gate() -> NoiseGate {
        let mut g = NoiseGate::default();
        g.set_rates(RATE, RATE);
        g
    }

    #[test]
    fn rms_matches_sine_level() {
        assert!((rms_db(&tone(-20.0, 4800)) + 20.0).abs() < 0.1);
        assert_eq!(rms_db(&[0.0; 480]), -120.0);
        assert_eq!(rms_db(&[]), -120.0);
    }

    #[test]
    fn disabled_gate_leaves_audio_untouched() {
        let mut g = gate();
        let original = tone(-70.0, BLOCK);
        let mut x = original.clone();
        g.process_input(&mut x, None);
        assert_eq!(x, original);
        assert!(g.is_open());
        let mut y = original.clone();
        g.process_output(&mut y, 0);
        assert_eq!(y, original);
    }

    #[test]
    fn voice_passes_and_quiet_noise_is_silenced_after_hold() {
        let mut g = gate();
        let original = tone(-20.0, BLOCK);
        let mut x = original.clone();
        g.process_input(&mut x, Some(-50.0));
        assert_eq!(x, original, "audio above the threshold must pass unchanged");
        // 保持時間 (250 ms) の間は開いたまま
        let mut quiet = tone(-65.0, BLOCK);
        let before = quiet.clone();
        g.process_input(&mut quiet, Some(-50.0));
        assert_eq!(quiet, before);
        assert!(g.is_open());
        // 保持を過ぎたら閉じて、傾斜のあとは 0
        for _ in 0..4 {
            let mut q = tone(-65.0, BLOCK);
            g.process_input(&mut q, Some(-50.0));
        }
        assert!(!g.is_open());
        let mut q = tone(-65.0, BLOCK);
        g.process_input(&mut q, Some(-50.0));
        assert!(q.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn release_and_attack_are_ramped_without_jumps() {
        let mut g = gate();
        let mut loud = tone(-20.0, BLOCK);
        g.process_input(&mut loud, Some(-50.0));
        let mut signal = Vec::new();
        // 閉じるまで静かな音 (直流で傾斜を見る)、そのあと大きな直流
        for _ in 0..6 {
            let mut q = vec![0.001f32; BLOCK]; // -60 dB
            g.process_input(&mut q, Some(-50.0));
            signal.extend(q);
        }
        for _ in 0..2 {
            let mut v = vec![0.5f32; BLOCK];
            g.process_input(&mut v, Some(-50.0));
            signal.extend(v);
        }
        let max_jump = signal
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0f32, f32::max);
        // 2 ms の傾斜で 0.5 まで: 1 サンプルあたり 0.5 / 96 程度
        assert!(max_jump < 0.006, "jump {max_jump}");
        assert_eq!(*signal.last().unwrap(), 0.5);
    }

    #[test]
    fn onset_inside_a_block_is_not_cut() {
        let mut g = gate();
        for _ in 0..8 {
            let mut q = vec![0.0f32; BLOCK];
            g.process_input(&mut q, Some(-50.0));
        }
        assert!(!g.is_open());
        // 後半 40 ms から声が始まるブロック: 声の区間は (2 ms の傾斜を除いて) そのまま通る
        let mut x = vec![0.0f32; BLOCK];
        let voice = tone(-20.0, BLOCK / 2);
        x[BLOCK / 2..].copy_from_slice(&voice);
        g.process_input(&mut x, Some(-50.0));
        let ramp_len = (RATE as usize * 2) / 1000;
        assert_eq!(&x[BLOCK / 2 + ramp_len..], &voice[ramp_len..]);
        assert!(g.is_open());
    }

    #[test]
    fn output_is_muted_only_after_a_long_closed_input() {
        let mut g = gate();
        let mute_after = 600;
        let mut voice = tone(-20.0, BLOCK);
        g.process_input(&mut voice, Some(-50.0));
        let mut muted_at = None;
        for i in 0..20 {
            let mut q = vec![0.0f32; BLOCK];
            g.process_input(&mut q, Some(-50.0));
            let mut out = vec![0.01f32; BLOCK];
            g.process_output(&mut out, mute_after);
            if muted_at.is_none() && *out.last().unwrap() == 0.0 {
                muted_at = Some(i);
            }
        }
        // 保持 250 ms + 傾斜 30 ms のあと、600 ms 閉じてから: 80 ms ブロックで 11 個目前後
        let muted_at = muted_at.expect("output must be muted");
        assert!((10..=12).contains(&muted_at), "muted at block {muted_at}");
        // 声が戻ったら出力もすぐ戻る
        let mut x = tone(-20.0, BLOCK);
        g.process_input(&mut x, Some(-50.0));
        let mut out = vec![0.01f32; BLOCK];
        g.process_output(&mut out, mute_after);
        assert_eq!(*out.last().unwrap(), 0.01);
    }

    #[test]
    fn rate_change_resets_the_state() {
        let mut g = gate();
        for _ in 0..8 {
            let mut q = vec![0.0f32; BLOCK];
            g.process_input(&mut q, Some(-50.0));
        }
        assert!(!g.is_open());
        g.set_rates(44_100, RATE);
        assert!(g.is_open());
        let mut x = vec![0.25f32; 441];
        g.process_input(&mut x, None);
        assert!(x.iter().all(|&v| v == 0.25));
    }
}
