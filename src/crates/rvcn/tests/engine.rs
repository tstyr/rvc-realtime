//! エンジンを実際に動かすテスト。モデルは環境変数 RVCN_TEST_ASSETS が指すフォルダから読む (その下に
//! `models/rvc/test_voice_v2_*.pth`、`downloads/hf/hubert_base.pt`、`downloads/hf/rmvpe.pt` を置く。
//! `index/test_10k.index` は任意)。無ければスキップする (CI など、モデルが無い環境のため)。
use rvcn::{Backend, Config, Engine, Error, Quality};
use std::path::PathBuf;

fn assets() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("RVCN_TEST_ASSETS")?);
    dir.join("downloads/hf/hubert_base.pt")
        .is_file()
        .then_some(dir)
}

fn config(assets: &PathBuf, model: &str) -> Config {
    Config {
        synth: assets.join(format!("models/rvc/{model}.pth")),
        hubert: assets.join("downloads/hf/hubert_base.pt"),
        rmvpe: Some(assets.join("downloads/hf/rmvpe.pt")),
        threads: 2,
        seed: Some(7),
        ..Config::default()
    }
}

fn tone(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| 0.2 * (i as f32 * 0.05).sin() * (1.0 + (i as f32 * 0.0007).sin()))
        .collect()
}

#[test]
fn flush_steps_preserve_the_batch_tail_and_expose_each_f0_window() {
    let Some(a) = assets() else { return };
    let mut cfg = config(&a, "test_voice_v2_40k");
    cfg.in_sample_rate = Some(44_100);
    cfg.out_sample_rate = Some(48_000);
    cfg.chunk_sec = 0.02;
    cfg.crossfade_sec = 0.02;
    cfg.sola_sec = 0.08;
    let input = tone(9_127);
    let (expected, position) = {
        let mut engine = Engine::new(&cfg).unwrap();
        engine.process(&input).unwrap();
        (engine.flush().unwrap().to_vec(), engine.position())
    };
    let mut engine = Engine::new(&cfg).unwrap();
    assert_eq!(engine.flush_step().unwrap(), (&[][..], true));
    engine.process(&input).unwrap();
    let mut output = Vec::new();
    let mut snapshot = rvcn::F0Snapshot::default();
    let mut steps = 0;
    loop {
        let before = engine.position().chunks;
        let (tail, done) = engine.flush_step().unwrap();
        output.extend_from_slice(tail);
        assert_eq!(engine.position().chunks, before + 1);
        engine.f0_snapshot(&mut snapshot).unwrap();
        assert_eq!(snapshot.chunk() as u64, before + 1);
        assert!(!snapshot.frames().is_empty());
        steps += 1;
        if done {
            break;
        }
        assert!(steps < 12);
    }
    assert!(steps > 1);
    assert_eq!(output, expected);
    assert_eq!(engine.position(), position);
    assert_eq!(engine.flush_step().unwrap(), (&[][..], true));
}

#[test]
fn gpu_list_follows_the_device_numbers() {
    for backend in [Backend::Cpu, Backend::TensorRt, Backend::Metal] {
        assert!(matches!(
            rvcn::probe_gpus(backend),
            Err(Error::Unsupported(_))
        ));
    }
    let found = rvcn::probe_gpus(Backend::DirectMl);
    if cfg!(not(feature = "directml")) {
        assert!(matches!(found, Err(Error::Unsupported(_))));
        return;
    }
    // GPU の無い計算機では空
    let list = found.unwrap();
    println!("{list:#?}");
    for (i, g) in list.iter().enumerate() {
        assert_eq!(g.device as usize, i);
        assert!(!g.name.is_empty());
        assert!(g.unusable.as_ref().is_none_or(|r| !r.is_empty()));
        if let Some(k) = g.duplicate_of {
            let original = &list[k as usize];
            assert_eq!(original.duplicate_of, None);
            assert_eq!((&original.name, &original.unusable), (&g.name, &g.unusable));
        }
    }
    let automatic = list.iter().filter(|g| g.automatic).count();
    assert!(automatic <= 1 && (automatic == 1 || list.iter().all(|g| g.unusable.is_some())));
}

#[cfg(feature = "directml")]
#[test]
fn a_missing_gpu_is_reported_as_a_gpu_error() {
    let Some(a) = assets() else { return };
    let cfg = Config {
        backend: Backend::DirectMl,
        device: Some(99),
        ..config(&a, "test_voice_v2_40k")
    };
    let e = Engine::new(&cfg).err().unwrap();
    assert!(matches!(&e, Error::Gpu(m) if m.contains("99")), "{e:?}");
}

#[test]
fn backends_and_probe() {
    assert_eq!(rvcn::abi_version(), 5);
    let list = rvcn::backends();
    assert_eq!(list.len(), 4);
    assert!(list[0].available && list[0].backend == Backend::Cpu);
    for b in &list {
        assert!(b.available || !b.reason.is_empty(), "{b:?}");
    }
    let Some(a) = assets() else { return };
    let info = rvcn::probe_model(&a.join("models/rvc/test_voice_v2_48k_nof0.pth")).unwrap();
    assert_eq!(
        (info.sample_rate, info.has_f0, info.n_speakers),
        (48000, false, 109)
    );
    assert!(matches!(
        rvcn::probe_model(&a.join("downloads/hf/rmvpe.pt")),
        Err(Error::Load(_))
    ));
    assert!(matches!(
        rvcn::probe_model(&a.join("no-such-file.pth")),
        Err(Error::Load(_))
    ));
}

#[test]
fn stream_is_deterministic_and_resets() {
    let Some(a) = assets() else { return };
    let cfg = config(&a, "test_voice_v2_32k_nof0");
    let mut e = Engine::new(&cfg).unwrap();
    let info = e.info().clone();
    assert_eq!(
        (
            info.model_sample_rate,
            info.in_sample_rate,
            info.out_sample_rate,
            info.has_f0
        ),
        (32000, 16000, 32000, false)
    );
    assert_eq!(
        (info.chunk_in_samples, info.chunk_out_samples),
        (1280, 2560)
    );
    assert_eq!(
        (
            info.chunk_sec,
            info.context_sec,
            info.crossfade_sec,
            info.sola_sec
        ),
        (0.08, 0.4, 0.05, 0.01)
    );
    assert!(
        (info.latency_sec - 0.06).abs() < 1e-12
            && info.resample_delay_in_sec == 0.0
            && info.resample_delay_out_sec == 0.0
    );
    let input = tone(info.chunk_in_samples * 4);
    let mut first = Vec::new();
    for chunk in input.chunks(info.chunk_in_samples) {
        assert_eq!(e.output_bound(chunk.len()), info.chunk_out_samples);
        let out = e.process(chunk).unwrap();
        assert_eq!(out.len(), info.chunk_out_samples);
        first.extend_from_slice(out);
    }
    let mut feature = rvcn::FeatureSnapshot::default();
    e.feature_snapshot(&mut feature).unwrap();
    assert_eq!(feature.valid, 1);
    assert_eq!(feature.index_active, 0);
    assert!(feature.input.iter().any(|value| *value != 0.0));
    assert_eq!(feature.input, feature.protected_phone);
    assert!(first.iter().all(|v| v.is_finite()) && first.iter().any(|v| v.abs() > 1e-4));
    assert_eq!(e.times().calls, 4);
    let p = e.position();
    assert_eq!(
        (
            p.input_samples,
            p.output_samples,
            p.chunks,
            p.input_end,
            p.buffered_input,
            p.pending_output
        ),
        (5120, 10240, 4, 5120, 0, 0)
    );
    // 同じ種の別エンジンは同じ出力
    let mut e2 = Engine::new(&cfg).unwrap();
    let mut second = Vec::new();
    let mut buf = vec![0.0; info.chunk_out_samples];
    for chunk in input.chunks(info.chunk_in_samples) {
        assert_eq!(e2.process_into(chunk, &mut buf).unwrap(), buf.len());
        second.extend_from_slice(&buf);
    }
    assert_eq!(first, second);
    // 範囲外
    assert!(matches!(e.set_pitch_shift(100.0), Err(Error::Argument(_))));
    assert!(matches!(e.set_speaker_id(100_000), Err(Error::Argument(_))));
    e.set_speaker_id(3).unwrap();
    // 途中までの入力は保持され、reset で消える
    assert!(e.process(&input[..10]).unwrap().is_empty());
    assert_eq!(e.position().buffered_input, 10);
    e.reset().unwrap();
    assert_eq!(e.position(), rvcn::Position::default());
    // 別スレッドへ移して使える (Send)
    std::thread::spawn(move || {
        let chunk = tone(e.info().chunk_in_samples);
        e.process(&chunk).unwrap();
    })
    .join()
    .unwrap();
}

/// 任意長の入力: 分け方を変えても出力は同じ。出力バッファが小さければ持ち越される。flush で残りが出る。
#[test]
fn any_input_length_gives_the_same_output() {
    let Some(a) = assets() else { return };
    let cfg = config(&a, "test_voice_v2_32k_nof0");
    let n = 1280usize;
    let input = tone(n * 5 + 700);
    let whole = {
        let mut e = Engine::new(&cfg).unwrap();
        let out = e.process(&input).unwrap().to_vec();
        assert_eq!(out.len(), 5 * 2560);
        let p = e.position();
        assert_eq!(
            (p.chunks, p.input_end, p.buffered_input, p.pending_output),
            (5, 6400, 700, 0)
        );
        out
    };
    for step in [1usize, 7, 331, 1279, 1280, 1281, 4000] {
        let mut e = Engine::new(&cfg).unwrap();
        let mut out = Vec::new();
        for piece in input.chunks(step) {
            out.extend_from_slice(e.process(piece).unwrap());
        }
        assert!(out == whole, "step {step}");
    }
    // 小さい出力バッファ: 入りきらない分は次の呼び出しへ。入力なしの呼び出しで取り出せる。
    let mut e = Engine::new(&cfg).unwrap();
    let mut out = Vec::new();
    let mut buf = [0f32; 1000];
    for piece in input.chunks(2000) {
        let k = e.process_into(piece, &mut buf).unwrap();
        out.extend_from_slice(&buf[..k]);
    }
    let pending = e.position().pending_output as usize;
    assert!(pending > 0 && e.output_bound(0) == pending);
    // 途中まで渡した時点の input_end は、最後に渡したサンプルを生んだチャンクのもの
    let p = e.position();
    assert_eq!(p.input_end, (p.output_samples.div_ceil(2560)) * 1280);
    loop {
        let k = e.process_into(&[], &mut buf).unwrap();
        if k == 0 {
            break;
        }
        out.extend_from_slice(&buf[..k]);
    }
    assert!(out == whole);
    // flush: 端数のチャンクと、遅延で残っていた分が出る。2 回目は何も出ない。
    let tail = e.flush().unwrap().to_vec();
    let p = e.position();
    assert_eq!(p.buffered_input, 0);
    // 入力 7100 サンプル = 14200 出力サンプル + 遅延 0.06 秒 (1920) 以上が出ている
    assert!(
        p.output_samples as usize >= 14200 + 1920 && tail.len() % 2560 == 0 && !tail.is_empty()
    );
    assert!(e.flush().unwrap().is_empty());
}

/// 周波数変換: 入出力のレートを指定すると、その比でサンプル数が決まり、遅延が info に出る。分け方によらない。
#[test]
fn sample_rate_conversion() {
    let Some(a) = assets() else { return };
    let mut cfg = config(&a, "test_voice_v2_32k_nof0");
    cfg.in_sample_rate = Some(48000);
    cfg.out_sample_rate = Some(48000);
    let mut e = Engine::new(&cfg).unwrap();
    let info = e.info().clone();
    assert_eq!(
        (
            info.in_sample_rate,
            info.out_sample_rate,
            info.model_sample_rate
        ),
        (48000, 48000, 32000)
    );
    assert_eq!(
        (info.chunk_in_samples, info.chunk_out_samples),
        (3840, 3840)
    );
    assert!(info.resample_delay_in_sec > 0.0 && info.resample_delay_out_sec > 0.0);
    assert!(
        (info.latency_sec - (0.06 + info.resample_delay_in_sec + info.resample_delay_out_sec))
            .abs()
            < 1e-12
    );
    let input: Vec<f32> = (0..3840 * 4)
        .map(|i| 0.2 * (i as f32 * 0.017).sin())
        .collect();
    let mut by_chunk = Vec::new();
    for chunk in input.chunks(3840) {
        let out = e.process(chunk).unwrap();
        assert_eq!(out.len(), 3840);
        by_chunk.extend_from_slice(out);
    }
    assert!(e.resample_ms() > 0.0 && e.resample_ms() < e.times().total_ms);
    // 4 チャンク目 (16 kHz 側で 5120 サンプル) が完成するのは、48 kHz の入力が 3 × 5119 + 1 個届いた時点
    assert_eq!(e.position().input_end, 3 * 5119 + 1);
    let mut e2 = Engine::new(&cfg).unwrap();
    let mut by_441 = Vec::new();
    for piece in input.chunks(441) {
        by_441.extend_from_slice(e2.process(piece).unwrap());
    }
    assert!(by_chunk == by_441);
    // レートの変更 (モデルは作り直さない): 44.1 kHz 入力、出力はモデルのレート
    e.set_sample_rates(Some(44100), None).unwrap();
    let info = e.info().clone();
    assert_eq!(
        (
            info.in_sample_rate,
            info.out_sample_rate,
            info.chunk_in_samples,
            info.chunk_out_samples
        ),
        (44100, 32000, 3528, 2560)
    );
    assert_eq!(e.position(), rvcn::Position::default());
    assert_eq!(e.process(&input[..3528]).unwrap().len(), 2560);
    assert!(matches!(
        e.set_sample_rates(Some(100), None),
        Err(Error::Argument(_))
    ));
    cfg.in_sample_rate = Some(500_000);
    assert!(matches!(Engine::new(&cfg), Err(Error::Argument(_))));
}

#[test]
fn errors() {
    let Some(a) = assets() else { return };
    let mut cfg = config(&a, "test_voice_v2_40k");
    cfg.rmvpe = None;
    assert!(matches!(Engine::new(&cfg), Err(Error::Load(m)) if m.contains("RMVPE")));
    let mut cfg = config(&a, "test_voice_v2_40k");
    cfg.chunk_sec = 0.085;
    assert!(matches!(Engine::new(&cfg), Err(Error::Argument(_))));
    let mut cfg = config(&a, "test_voice_v2_40k");
    cfg.backend = if cfg!(target_os = "macos") {
        Backend::DirectMl
    } else {
        Backend::Metal
    };
    assert!(matches!(Engine::new(&cfg), Err(Error::Unsupported(_))));
}

/// index: 混合率 0 は index なしとビット一致、混合率を上げると出力が変わり、動作中の切り替えは次のチャンクから効く。
/// 音量の追従: 0 では 1 ビットも変わらず、1 では出力の強弱が入力に従う。次のチャンクから効き、reset でも残る。
#[test]
fn loudness_follow() {
    let Some(a) = assets() else { return };
    let cfg = config(&a, "test_voice_v2_40k");
    // 一定の大きさの音。前半は大きく、後半は 26 dB 小さい
    let mut input: Vec<f32> = (0..16_000 * 3)
        .map(|i| 0.2 * (i as f32 * 0.05).sin())
        .collect();
    let half = input.len() / 2;
    for v in &mut input[half..] {
        *v *= 0.05;
    }
    let plain = {
        let mut engine = Engine::new(&cfg).unwrap();
        engine.process(&input).unwrap().to_vec()
    };
    // reset は乱数を巻き戻さないので、ビット単位の比較は新しいエンジンで行う
    let mut engine = Engine::new(&cfg).unwrap();
    engine.set_loudness_follow(0.0).unwrap();
    assert!(engine.process(&input).unwrap() == plain);

    engine.set_loudness_follow(1.0).unwrap();
    engine.reset().unwrap();
    let followed = engine.process(&input).unwrap().to_vec();
    assert_eq!(followed.len(), plain.len());
    assert!(followed.iter().all(|v| v.is_finite()));
    let level = |x: &[f32]| 10.0 * (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).log10();
    // 境目から離れた 0.8 秒ずつを比べる (出力は 40 kHz)
    let rate = engine.info().out_sample_rate as usize;
    let part = rate * 8 / 10;
    let (loud, quiet) = (rate / 2, plain.len() - part);
    let input_part = 16_000 * 8 / 10;
    let fall_in =
        level(&input[8_000..8_000 + input_part]) - level(&input[input.len() - input_part..]);
    let fall_out = level(&followed[loud..loud + part]) - level(&followed[quiet..]);
    assert!((fall_in - fall_out).abs() < 3.0, "{fall_in} {fall_out}");
    // モデルだけではここまで従わない (従うなら、上の比較は補正を確かめたことにならない)
    let fall_plain = level(&plain[loud..loud + part]) - level(&plain[quiet..]);
    assert!((fall_in - fall_plain).abs() > 4.0, "{fall_in} {fall_plain}");
    // 音量が落ちる時刻は、入力の境目 + エンジンの遅延 (10 ms ごとに見て、窓の幅の分のずれは許す)
    let half_way = level(&followed[loud..loud + part]) - fall_in / 2.0;
    let frame = rate / 100;
    let fell = (rate..followed.len() - frame * 4)
        .step_by(frame)
        .find(|&at| level(&followed[at..at + frame * 4]) < half_way)
        .unwrap() as f64
        / rate as f64;
    let expected = half as f64 / 16_000.0 + engine.info().latency_sec;
    assert!((fell - expected).abs() < 0.04, "{fell} {expected}");

    for bad in [-0.1, 1.1, f32::NAN] {
        assert!(matches!(
            engine.set_loudness_follow(bad),
            Err(Error::Argument(_))
        ));
    }
}

/// 自然さの処理: すべて無効なら 1 ビットも変わらない。個別に有効にでき、位相と乱数の持ち越しは reset で消える。
#[test]
fn quality_options() {
    let Some(a) = assets() else { return };
    let cfg = config(&a, "test_voice_v2_40k");
    let input: Vec<f32> = (0..16_000 * 2)
        .map(|i| {
            let t = i as f32 / 16_000.0;
            0.2 * (t * 1_000.0).sin() * (t * 3.0).sin().max(0.0)
        })
        .collect();
    let run = |quality: Option<Quality>| {
        let mut engine = Engine::new(&cfg).unwrap();
        if let Some(q) = quality {
            engine.set_quality(q).unwrap();
        }
        let out = engine.process(&input).unwrap().to_vec();
        let mut snapshot = rvcn::QualitySnapshot::default();
        engine.quality_snapshot(&mut snapshot).unwrap();
        assert_eq!(snapshot.chunk() as u64, engine.position().chunks);
        assert!(snapshot.sola_score().abs() <= 1.01);
        assert!((0.0..=10.01).contains(&snapshot.sola_offset_ms()));
        assert!(snapshot.frames().is_empty(), "no index is loaded");
        out
    };
    let plain = run(None);
    assert!(run(Some(Quality::default())) == plain);
    for quality in [
        Quality {
            unvoiced_f0: true,
            ..Quality::default()
        },
        Quality {
            coherent: true,
            ..Quality::default()
        },
        Quality {
            steady_sola: true,
            ..Quality::default()
        },
    ] {
        let out = run(Some(quality));
        assert_eq!(out.len(), plain.len());
        assert!(out.iter().all(|v| v.is_finite()));
        assert!(out != plain, "{quality:?} changed nothing");
    }
    // index が無ければ、適応混合は何も変えない
    assert!(
        run(Some(Quality {
            adaptive_index: 1.0,
            ..Quality::default()
        })) == plain
    );
    let mut engine = Engine::new(&cfg).unwrap();
    for bad in [-0.1, 1.1, f32::NAN] {
        assert!(matches!(
            engine.set_quality(Quality {
                adaptive_index: bad,
                ..Quality::default()
            }),
            Err(Error::Argument(_))
        ));
    }
}

#[test]
fn index_search() {
    let Some(a) = assets() else { return };
    let index = a.join("index/test_10k.index");
    if !index.is_file() {
        return; // 任意のファイル (faiss IVF Flat、768 次元)。無ければスキップ
    }
    let probe = rvcn::probe_index(&index).unwrap();
    assert_eq!((probe.vectors, probe.lists, probe.nprobe), (10_000, 256, 1));
    assert!(
        matches!(rvcn::probe_index(&a.join("downloads/hf/rmvpe.pt")), Err(Error::Load(m)) if m.contains("index"))
    );
    let run = |cfg: &Config, switch: Option<(usize, f32, f32)>| {
        let mut e = Engine::new(cfg).unwrap();
        let n = e.info().chunk_in_samples;
        let input = tone(n * 6);
        let mut out = Vec::new();
        let mut searched = Vec::new();
        for (i, chunk) in input.chunks(n).enumerate() {
            if let Some((at, ratio, protect)) = switch {
                if i == at {
                    e.set_index(ratio, protect).unwrap();
                }
            }
            out.extend_from_slice(e.process(chunk).unwrap());
            searched.push(e.index_ms() > 0.0);
        }
        (out, searched, e.info().clone())
    };
    let plain = config(&a, "test_voice_v2_40k");
    let (base, searched, info) = run(&plain, None);
    assert!(!info.index_loaded && searched.iter().all(|s| !s));
    let mut cfg = plain.clone();
    cfg.index = Some(index);
    let (zero, searched, info) = run(&cfg, None);
    assert!(
        info.index_loaded
            && info.index_vectors == 10_000
            && info.index_lists == 256
            && info.index_queries == 6
    );
    assert_eq!(info.index_bytes, probe.memory_bytes);
    assert!(searched.iter().all(|s| !s));
    assert_eq!(base, zero);
    cfg.index_ratio = 0.75;
    cfg.protect = 0.33;
    let (mixed, searched, _) = run(&cfg, None);
    assert!(searched.iter().all(|s| *s));
    assert!(mixed.iter().all(|v| v.is_finite()) && mixed != base);
    // 3 チャンク目から有効にする: それまでは index なしと同じ
    cfg.index_ratio = 0.0;
    let (late, searched, info) = run(&cfg, Some((3, 0.75, 0.33)));
    assert_eq!(searched, [false, false, false, true, true, true]);
    let n = info.chunk_out_samples;
    assert_eq!(late[..3 * n], base[..3 * n]);
    assert_ne!(late[3 * n..], base[3 * n..]);
    // 範囲外
    let mut e = Engine::new(&cfg).unwrap();
    assert!(matches!(e.set_index(1.5, 0.5), Err(Error::Argument(_))));
    assert!(matches!(e.set_index(0.5, 0.6), Err(Error::Argument(_))));
    cfg.index = Some(a.join("downloads/hf/rmvpe.pt"));
    assert!(matches!(Engine::new(&cfg), Err(Error::Load(_))));
}

/// GPU バックエンド (環境変数 RVCN_TEST_BACKEND=metal / directml / tensorrt で指定したときだけ実行):
/// コア API の動作 (任意長入力、周波数変換、レート変更) が CPU と同じで、出力が CPU の出力に近いこと。
#[test]
fn gpu_backend_through_the_core_api() {
    let Some(a) = assets() else { return };
    let Some(backend) = std::env::var("RVCN_TEST_BACKEND")
        .ok()
        .and_then(|n| Backend::from_name(&n))
    else {
        return;
    };
    let status = rvcn::backend_status(backend);
    assert!(status.available, "{status:?}");
    let mut cfg = config(&a, "test_voice_v2_40k_nof0");
    cfg.sola_sec = 0.0; // SOLA があると、わずかな数値差でずらし量が変わり波形の比較にならない
    let input = tone(1280 * 6);
    let mut cpu = Engine::new(&cfg).unwrap();
    let reference = cpu.process(&input).unwrap().to_vec();
    cfg.backend = backend;
    cfg.cache_dir = std::env::var_os("RVCN_TEST_CACHE").map(PathBuf::from);
    let mut e = Engine::new(&cfg).unwrap();
    assert_eq!(e.info().backend, backend);
    let mut out = Vec::new();
    for piece in input.chunks(997) {
        out.extend_from_slice(e.process(piece).unwrap());
    }
    assert_eq!(out.len(), reference.len());
    let (mut sig, mut err) = (0f64, 0f64);
    for (r, v) in reference.iter().zip(&out) {
        sig += (*r as f64).powi(2);
        err += (*r as f64 - *v as f64).powi(2);
    }
    let snr = 10.0 * (sig / err.max(1e-30)).log10();
    println!(
        "{} vs cpu: SNR {snr:.1} dB, {}",
        backend.name(),
        e.info().description
    );
    assert!(snr > 20.0, "SNR {snr:.1} dB");
    assert_eq!(e.position().chunks, 6);
    // レートの変更と flush
    e.set_sample_rates(Some(48000), Some(48000)).unwrap();
    assert_eq!(
        (e.info().chunk_in_samples, e.info().chunk_out_samples),
        (3840, 3840)
    );
    let n = e.process(&tone(3840 * 2 + 100)).unwrap().len();
    assert_eq!(n, 3840 * 2);
    assert!(!e.flush().unwrap().is_empty());
    assert_eq!(e.position().buffered_input, 0);
}

/// TensorRT (RVCN_TEST_BACKEND=tensorrt のときだけ実行): 生きているストリームと長さが同じなら HuBERT / RMVPE を
/// 使いまわす。使いまわして作ったストリームの出力は、単独で作ったものとビット一致し、元のストリームを捨てても動き、
/// 2 つのストリームを別スレッドから同時に使っても出力は変わらない。
#[test]
fn tensorrt_reuses_hubert_and_rmvpe_between_streams() {
    let Some(a) = assets() else { return };
    if std::env::var("RVCN_TEST_BACKEND").ok().as_deref() != Some("tensorrt") {
        return;
    }
    let cache = std::env::var_os("RVCN_TEST_CACHE").map(PathBuf::from);
    let cfg = |model: &str| {
        let mut c = config(&a, model);
        c.backend = Backend::TensorRt;
        c.cache_dir = cache.clone();
        c.context_sec = 0.33; // 他のテスト (並行して走る) のストリームと段を共有しない長さ
        c
    };
    let input = tone(1280 * 8);
    let reused = |e: &Engine| {
        let d = &e.info().description;
        let at = d
            .find("reused=")
            .expect("description names the reused stages");
        d[at + 7..].split(' ').next().unwrap().to_string()
    };
    // 単独で作ったときの出力
    let alone = {
        let mut e = Engine::new(&cfg("test_voice_v2_32k")).unwrap();
        assert_eq!(reused(&e), "none");
        e.process(&input).unwrap().to_vec()
    };
    let mut first = Engine::new(&cfg("test_voice_v2_40k")).unwrap();
    assert_eq!(reused(&first), "none");
    let first_out = first.process(&input).unwrap().to_vec();
    // 同じ長さの別モデル: 両方を使いまわす
    let mut second = Engine::new(&cfg("test_voice_v2_32k")).unwrap();
    assert_eq!(reused(&second), "hubert+rmvpe");
    // F0 なしのモデルは HuBERT だけ、チャンク長が違えば (rolling では) RMVPE だけ
    assert_eq!(
        reused(&Engine::new(&cfg("test_voice_v2_40k_nof0")).unwrap()),
        "hubert"
    );
    let mut longer = cfg("test_voice_v2_40k");
    longer.chunk_sec = 0.16;
    assert_eq!(reused(&Engine::new(&longer).unwrap()), "rmvpe");
    // 2 つのストリームを同時に使う
    let (out2, again) = std::thread::scope(|s| {
        let h = s.spawn(|| {
            first.reset().unwrap();
            first.process(&input).unwrap().to_vec()
        });
        let out2 = second.process(&input).unwrap().to_vec();
        (out2, h.join().unwrap())
    });
    assert!(out2 == alone, "a stream built on reused stages differs");
    assert_eq!(again.len(), first_out.len());
    // 元のストリームを捨てても、残ったストリームは動く (段は最後の利用者がいなくなるまで残る)
    drop(first);
    second.reset().unwrap();
    assert_eq!(second.process(&input).unwrap().len(), alone.len());
    drop(second);
    // 誰も使っていなければ作り直す
    assert_eq!(
        reused(&Engine::new(&cfg("test_voice_v2_32k")).unwrap()),
        "none"
    );
}

/// TensorRT (RVCN_TEST_BACKEND=tensorrt のときだけ実行): プランのキャッシュはモデルファイルの中身で引く。
/// 同じパスのファイルを別のモデルに置き換えたら、更新時刻を元に戻してあっても古いプランは使わない。
/// 中身が同じなら、パスが違っても同じプランを使う。
#[test]
fn tensorrt_plan_cache_follows_the_file_content() {
    let Some(a) = assets() else { return };
    if std::env::var("RVCN_TEST_BACKEND").ok().as_deref() != Some("tensorrt") {
        return;
    }
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("plan-cache-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("cache")).unwrap();
    let original = |model: &str| a.join(format!("models/rvc/{model}.pth"));
    let slot = dir.join("voice.pth");
    let cfg = |synth: &PathBuf| {
        let mut c = config(&a, "test_voice_v2_40k_nof0");
        c.synth = synth.clone();
        c.backend = Backend::TensorRt;
        c.cache_dir = Some(dir.join("cache"));
        c.context_sec = 0.29; // 他のテストと段を共有しない長さ
        c
    };
    let input = tone(1280 * 6);
    // (モデルのレート, プランの状態, 出力)
    let run = |synth: &PathBuf| {
        let mut e = Engine::new(&cfg(synth)).unwrap();
        let info = e.info().clone();
        let plan = info.description.rsplit("plan=").next().unwrap().to_string();
        (
            info.model_sample_rate,
            plan,
            e.process(&input).unwrap().to_vec(),
        )
    };
    std::fs::copy(original("test_voice_v2_40k_nof0"), &slot).unwrap();
    let (rate, plan, first) = run(&slot);
    assert_eq!((rate, plan.as_str()), (40000, "built"));
    let (_, plan, again) = run(&slot);
    assert_eq!(plan, "cached");
    assert!(again == first);
    // 同じパスを別のモデルに置き換え、更新時刻を元に戻す
    let stamp = std::fs::metadata(&slot).unwrap().modified().unwrap();
    std::fs::copy(original("test_voice_v2_48k_nof0"), &slot).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&slot)
        .unwrap()
        .set_modified(stamp)
        .unwrap();
    let (rate, plan, replaced) = run(&slot);
    assert_eq!(
        (rate, plan.as_str()),
        (48000, "built"),
        "the plan of the replaced file was used"
    );
    // 元のファイルを別のパスから: 中身が同じなので、いま作ったプランを使い、出力も同じ
    let (rate, plan, direct) = run(&original("test_voice_v2_48k_nof0"));
    assert_eq!((rate, plan.as_str()), (48000, "cached"));
    assert!(direct == replaced);
    // 戻すと、最初のプランをまた使う
    std::fs::copy(original("test_voice_v2_40k_nof0"), &slot).unwrap();
    let (rate, plan, back) = run(&slot);
    assert_eq!((rate, plan.as_str()), (40000, "cached"));
    assert!(back == first);
    let _ = std::fs::remove_dir_all(&dir);
}
