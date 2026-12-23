//! GPU の喪失からの復帰を、実際の GPU で確かめる。`--features test-hooks` のときだけ組み込む。
//! モデルは環境変数 RVCN_TEST_ASSETS が指すフォルダから (server_core.rs と同じ配置)。無ければスキップする。
#![cfg(feature = "test-hooks")]
use serde_json::json;
use server_core::{InputKind, OutputKind, Route, ServerCore, ServerCoreOptions, State, Status};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

const LONG: Duration = Duration::from_secs(180);

fn assets() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("RVCN_TEST_ASSETS")?);
    dir.join("downloads/hf/hubert_base.pt")
        .is_file()
        .then_some(dir)
}

fn hook(name: &str, value: &str) {
    // SAFETY: このファイルのテストは 1 つだけで、エンジンは Windows の API で環境変数を読む。
    unsafe { std::env::set_var(name, value) };
}

struct Bench {
    core: Arc<ServerCore>,
    data: PathBuf,
    port: u64,
    blocks: Arc<AtomicUsize>,
}

impl Bench {
    fn open(a: &PathBuf) -> Bench {
        let data = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("server_core-recovery-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let core = Arc::new(
            ServerCore::new(ServerCoreOptions {
                data_dir: data.clone(),
                hubert: a.join("downloads/hf/hubert_base.pt"),
                rmvpe: a.join("downloads/hf/rmvpe.pt"),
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
        );
        let model = core
            .models()
            .import_file(&a.join("models/rvc/test_voice_v2_40k.pth"), "voice")
            .unwrap();
        core.set_route(Route {
            input: InputKind::Ws,
            output: OutputKind::Ws,
            ..Route::default()
        })
        .unwrap();
        core.select_model(&model.id).unwrap();
        let blocks = Arc::new(AtomicUsize::new(0));
        let count = blocks.clone();
        let port = core
            .port()
            .attach(
                16_000,
                40_000,
                Box::new(move |b| {
                    assert!(b.samples.iter().all(|v| v.is_finite()));
                    count.fetch_add(1, Ordering::Relaxed);
                    true
                }),
            )
            .unwrap();
        Bench {
            core,
            data,
            port,
            blocks,
        }
    }

    fn start(&self) -> Status {
        self.core.start().unwrap();
        assert!(self.core.wait_settled(LONG));
        self.core.status()
    }

    /// 音声を流し続けて、`n` ブロック受け取るまで待つ。
    fn convert(&self, n: usize) {
        let (from, t) = (self.blocks.load(Ordering::Relaxed), Instant::now());
        let tone: Vec<f32> = (0..1280).map(|i| 0.2 * (i as f32 * 0.05).sin()).collect();
        while self.blocks.load(Ordering::Relaxed) < from + n {
            assert!(t.elapsed() < LONG, "{:?}", self.core.status());
            assert!(self.core.port().push(self.port, &tone));
            std::thread::sleep(Duration::from_millis(80));
        }
    }

    fn engine(&self) -> String {
        self.core.status().engine.expect("engine").backend
    }
}

#[test]
fn conversion_survives_gpu_failures() {
    let Some(a) = assets() else { return };
    let b = Bench::open(&a);

    // 初回に、GPU の一覧が 5 秒でそろわない: CPU で始め、そろったら GPU に切り替える
    b.core.detect_gpus_with(|| {
        std::thread::sleep(Duration::from_secs(12));
        rvcn::probe_gpus(rvcn::Backend::DirectMl)
    });
    b.start();
    assert_eq!(b.engine(), "cpu");
    b.convert(2);
    assert!(!b.core.status().gpus_ready);
    let t = Instant::now();
    while !b.core.status().gpus_ready {
        assert!(t.elapsed() < LONG);
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(b.core.wait_settled(LONG));
    let st = b.core.status();
    assert_eq!(
        (b.engine().as_str(), st.backend_fallback),
        ("directml", None)
    );
    b.convert(2);
    b.core.stop().unwrap();
    b.core.flush();
    let saved = std::fs::read_to_string(b.data.join("settings.json")).unwrap();

    // 1 回だけ失われる: GPU で作り直して続ける。経路は開き直した扱い (stream_generation が 1 つ進む)
    hook("RVCN_TEST_DEVICE_LOSS", "4");
    let st = b.start();
    assert_eq!(st.state, State::Running, "{:?}", st.last_error);
    b.convert(12);
    let now = b.core.status();
    assert_eq!(
        (b.engine().as_str(), &now.backend_fallback),
        ("directml", &None)
    );
    assert_eq!(now.stream_generation, st.stream_generation + 1);
    b.core.stop().unwrap();

    // 作り直したあと、60 秒以内にまた失われる: この開始の間は CPU で続ける。設定は変えない
    hook("RVCN_TEST_DEVICE_LOSS", "3,3");
    b.start();
    b.convert(12);
    let now = b.core.status();
    assert_eq!((b.engine().as_str(), now.state), ("cpu", State::Running));
    let fallback = now.backend_fallback.unwrap();
    assert_eq!(
        (fallback.from.as_str(), fallback.to.as_str()),
        ("directml", "cpu")
    );
    assert!(
        fallback.reason.contains("device lost"),
        "{}",
        fallback.reason
    );
    assert_eq!(b.core.settings().global.backend, "directml");
    // 即時に反映する設定では CPU のまま、開始し直すと GPU から試す
    b.core.patch_settings(&json!({"pitch_shift": 2.0})).unwrap();
    assert!(b.core.wait_settled(LONG));
    assert_eq!(b.engine(), "cpu");
    let st = b.start();
    assert_eq!(
        (b.engine().as_str(), st.backend_fallback),
        ("directml", None)
    );
    b.convert(2);
    b.core.stop().unwrap();

    // 構築中に続けて失われる: CPU で始まる。エンジンを作り直す設定を変えると GPU から試す
    hook("RVCN_TEST_DEVICE_LOSS", "build,build");
    b.core.patch_settings(&json!({"chunk_sec": 0.16})).unwrap();
    let st = b.start();
    assert_eq!((b.engine().as_str(), st.state), ("cpu", State::Running));
    let reason = st.backend_fallback.unwrap().reason;
    assert!(reason.contains("device lost"), "{reason}");
    b.convert(2);
    b.core.patch_settings(&json!({"chunk_sec": 0.08})).unwrap();
    assert!(b.core.wait_settled(LONG));
    let st = b.core.status();
    assert_eq!(
        (b.engine().as_str(), st.backend_fallback),
        ("directml", None)
    );

    // エンジンの中のやり直し (重みの渡し方を変えて 1 回) も失敗する: それも GPU の失敗として扱い、CPU で始まる
    hook("RVCN_DML_WEIGHTS", "upload");
    hook("RVCN_TEST_DEVICE_LOSS", "build,build,build,build");
    let st = b.start();
    assert_eq!((b.engine().as_str(), st.state), ("cpu", State::Running));
    let reason = st.backend_fallback.unwrap().reason;
    assert!(reason.contains("the second attempt failed too"), "{reason}");
    hook("RVCN_DML_WEIGHTS", "");
    hook("RVCN_TEST_DEVICE_LOSS", "");

    // 無い GPU、古い DirectML: 理由が読める
    b.core.patch_settings(&json!({"gpu_device": 9})).unwrap();
    assert!(b.core.wait_settled(LONG));
    let reason = b.core.status().backend_fallback.unwrap().reason;
    assert!(reason.contains("no GPU with number 9"), "{reason}");
    b.core.patch_settings(&json!({"gpu_device": null})).unwrap();
    hook("RVCN_TEST_FEATURE_LEVEL", "5000");
    let reason = b.start().backend_fallback.unwrap().reason;
    assert!(reason.contains("feature level 5.0"), "{reason}");
    let list = rvcn::probe_gpus(rvcn::Backend::DirectMl).unwrap();
    assert!(
        list.iter()
            .all(|g| g.unusable.as_ref().is_some_and(|r| r.contains("5.0")))
    );
    hook("RVCN_TEST_FEATURE_LEVEL", "");
    hook("RVCN_TEST_DIRECTML_DLL", "no-such-directml.dll");
    let list = rvcn::probe_gpus(rvcn::Backend::DirectMl).unwrap();
    assert!(
        list.iter()
            .all(|g| g.unusable.as_ref().is_some_and(|r| r.contains("not found")))
    );
    hook("RVCN_TEST_DIRECTML_DLL", "DirectML.dll");
    b.core.stop().unwrap();
    assert!(b.core.wait_settled(LONG));
    b.core.patch_settings(&json!({"pitch_shift": 0.0})).unwrap();
    b.core.flush();
    let end = std::fs::read_to_string(b.data.join("settings.json")).unwrap();
    assert_eq!(end, saved, "保存した設定は変わらない");

    // CPU でも起きる失敗 (壊れたモデル) では、CPU に替えない
    let id = b.core.settings().model_id.unwrap();
    std::fs::write(b.core.models().model_path(&id).unwrap(), b"broken").unwrap();
    let st = b.start();
    assert_eq!((st.state, st.backend_fallback), (State::Error, None));
    assert!(!st.last_error.unwrap().contains("GPU"));
    b.core.port().detach(b.port);
}
