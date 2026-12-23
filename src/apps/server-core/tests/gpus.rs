//! GPU の一覧と、初回のバックエンドの選択。GPU もモデルも要らない (一覧は偽物を渡す)。
//! データディレクトリは cargo の一時ディレクトリ (target/tmp) の下に作る。
use serde_json::json;
use server_core::{ResetTarget, ServerCore, ServerCoreOptions};
use std::{
    path::PathBuf,
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};

fn data(name: &str) -> PathBuf {
    let data = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
        .join(format!("server_core-gpus-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    data
}

fn open(data: &PathBuf) -> Arc<ServerCore> {
    Arc::new(
        ServerCore::new(ServerCoreOptions {
            data_dir: data.clone(),
            hubert: data.join("none/hubert_base.pt"),
            rmvpe: data.join("none/rmvpe.pt"),
            cache_dir: None,
            device_rate: 48_000,
            device_period_ms: 10,
            thread_priority: Default::default(),
            process_priority: Default::default(),
            shared: server_core::SharedOptions {
                hubert_explicit: true,
                rmvpe_explicit: true,
                ..Default::default()
            },
            all_audio_devices: false,
        })
        .unwrap(),
    )
}

fn gpu(dedicated_mib: u64, unusable: Option<&str>) -> rvcn::GpuInfo {
    rvcn::GpuInfo {
        device: 0,
        duplicate_of: None,
        name: "Test GPU".into(),
        vendor_id: 0x1002,
        dedicated_bytes: dedicated_mib << 20,
        unusable: unusable.map(Into::into),
        automatic: true,
    }
}

fn detect(core: &Arc<ServerCore>, found: rvcn::Result<Vec<rvcn::GpuInfo>>) {
    core.detect_gpus_with(move || found);
    wait_ready(core);
}

fn wait_ready(core: &ServerCore) {
    let t = Instant::now();
    while !core.status().gpus_ready {
        assert!(t.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn saved_backend(data: &PathBuf) -> Option<String> {
    let text = std::fs::read_to_string(data.join("settings.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(v["global"]["backend"].as_str()?.to_string())
}

#[test]
fn the_first_run_takes_a_suitable_gpu_and_remembers_it() {
    let d = data("first");
    let core = open(&d);
    let initial = core.settings().global.backend;
    // 調べるまでは、設定の初期値のまま。一覧も無い
    assert!(core.gpus().is_none() && !core.status().gpus_ready);
    detect(&core, Ok(vec![gpu(8176, None)]));
    assert_eq!(core.settings().global.backend, "directml");
    assert_eq!(core.default_settings().backend, "directml");
    assert_eq!(core.recommended_backend(), "directml");
    core.flush();
    assert_eq!(saved_backend(&d).as_deref(), Some("directml"));
    // データの初期化のあとは、また初回と同じ
    core.patch_settings(&json!({"backend": "cpu"})).unwrap();
    core.reset(&[ResetTarget::Settings].into_iter().collect())
        .unwrap();
    assert_eq!(core.settings().global.backend, "directml");
    drop(core);

    // 使えない、または小さい GPU では、初期値のまま
    for (name, found) in [
        ("small", Ok(vec![gpu(512, None)])),
        ("old", Ok(vec![gpu(8176, Some("too old"))])),
        ("none", Ok(vec![])),
        ("error", Err(rvcn::Error::Gpu("dxgi".into()))),
    ] {
        let core = open(&data(name));
        detect(&core, found);
        assert_eq!(core.settings().global.backend, initial, "{name}");
        assert_eq!(core.recommended_backend(), initial, "{name}");
    }
}

#[test]
fn a_saved_setting_is_never_changed() {
    let d = data("saved");
    let core = open(&d);
    core.patch_settings(&json!({"output_gain_db": 1.0}))
        .unwrap();
    core.flush();
    let saved = saved_backend(&d).unwrap();
    drop(core);
    let core = open(&d);
    detect(&core, Ok(vec![gpu(8176, None)]));
    assert_eq!(core.settings().global.backend, saved);
    core.flush();
    assert_eq!(saved_backend(&d).unwrap(), saved);
    // 勧めるだけ
    assert_eq!(core.recommended_backend(), "directml");
    drop(core);

    // 読めない設定ファイルも「初回」ではない
    let d = data("broken");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("settings.json"), "{").unwrap();
    let core = open(&d);
    let before = core.settings().global.backend;
    detect(&core, Ok(vec![gpu(8176, None)]));
    assert_eq!(core.settings().global.backend, before);
}

#[test]
fn a_slow_probe_does_not_hold_anything_up_and_respects_the_user() {
    let core = open(&data("slow"));
    let (finish, wait) = mpsc::channel::<()>();
    let t = Instant::now();
    core.detect_gpus_with(move || {
        let _ = wait.recv();
        Ok(vec![gpu(8176, None)])
    });
    let list = core.gpus().unwrap();
    assert!(!list.ready && list.adapters.is_empty());
    assert_eq!(core.recommended_backend(), core.default_settings().backend);
    let revision = core.status().revision;
    // 待っている間に利用者が CPU を選んだ
    core.patch_settings(&json!({"backend": "cpu"})).unwrap();
    assert!(t.elapsed() < Duration::from_secs(5));
    finish.send(()).unwrap();
    wait_ready(&core);
    assert_eq!(core.settings().global.backend, "cpu");
    assert!(core.status().revision > revision, "画面に知らせる");
}
