//! Windows で起動できなかったときの知らせ。このプログラムはコンソールを持たないので、原因、ログの場所、
//! 次にすることをメッセージの窓で伝える。文章を作る部分は OS に依存しない関数にして、試験する。
#![cfg_attr(not(windows), allow(dead_code))]

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    time::Duration,
};

/// サーバがウィンドウを開いたことを知らせるファイル (起動した側が場所を決め、ウィンドウのプロセスが作る)。
pub const READY_FILE_ENV: &str = "VCCLIENT_READY_FILE";
const STDERR_CHARS: usize = 600;
const STDERR_PREFIX: &str = "vcclient-server-stderr-";
const STDERR_SUFFIX: &str = ".log";
/// これより古い、前の起動の標準エラー出力のファイルは消す。
const STDERR_KEEP: Duration = Duration::from_secs(24 * 60 * 60);
const WEBVIEW2_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Language {
    Japanese,
    English,
}

impl Language {
    /// Windows の言語 ID (LANGID)。下位 10 ビットが主言語で、0x11 が日本語。
    pub fn from_langid(id: u16) -> Self {
        if id & 0x3ff == 0x11 {
            Self::Japanese
        } else {
            Self::English
        }
    }
}

#[derive(Debug)]
pub enum Failure {
    NoWebView2,
    /// 足りない CPU の機能 (AVX2 など)
    Cpu(Vec<&'static str>),
    ServerMissing(PathBuf),
    Spawn(PathBuf, String),
    /// 終了の状態と、標準エラー出力
    ServerExited(String, String),
    NotAnswering(u64),
    Window(String),
}

/// エンジンが使う命令のうち、この CPU に無いもの。
pub fn missing_cpu_features(avx2: bool, fma: bool, f16c: bool) -> Vec<&'static str> {
    [("AVX2", avx2), ("FMA", fma), ("F16C", f16c)]
        .into_iter()
        .filter(|(_, present)| !present)
        .map(|(name, _)| name)
        .collect()
}

/// 利用者のフォルダの場所 (利用者名を含む) を %USERPROFILE% に置き換える。
/// 区切りが `\`、`/`、`\\` (ログの引用符の中) のどれでも、大文字と小文字が違っても置き換える。
pub fn redact(text: &str, profile: &str) -> String {
    let profile = profile.trim_end_matches(['\\', '/']);
    // ドライブ名だけのような短い値は、置き換えると読めなくなる
    if profile.len() <= 3 {
        return text.to_string();
    }
    let mut result = text.to_string();
    for separator in ["\\\\", "\\", "/"] {
        let needle = profile.replace('\\', separator).to_ascii_lowercase();
        // ASCII の小文字化はバイト位置を変えないので、同じ位置で元の文字列を切れる
        let lower = result.to_ascii_lowercase();
        let mut replaced = String::with_capacity(result.len());
        let mut start = 0;
        for (at, _) in lower.match_indices(&needle) {
            let end = at + needle.len();
            // C:\Users\ab が C:\Users\abc に一致しないように
            let longer_name = result[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '-');
            if !longer_name {
                replaced.push_str(&result[start..at]);
                replaced.push_str("%USERPROFILE%");
                start = end;
            }
        }
        replaced.push_str(&result[start..]);
        result = replaced;
    }
    result
}

/// サーバの標準エラー出力を受けるファイルの名前。起動ごとに別にする。
pub fn stderr_file_name(pid: u32) -> String {
    format!("{STDERR_PREFIX}{pid}{STDERR_SUFFIX}")
}

/// `stderr_file_name` が作る名前か (消してよいのはこの形だけ)。
pub fn is_stderr_file_name(name: &str) -> bool {
    name.strip_prefix(STDERR_PREFIX)
        .and_then(|rest| rest.strip_suffix(STDERR_SUFFIX))
        .is_some_and(|pid| !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit()))
}

/// 前の起動の標準エラー出力のファイルのうち、古いものを消す。
pub fn remove_old_stderr_files(folder: &Path, now: std::time::SystemTime) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(is_stderr_file_name) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| now.duration_since(at).ok())
            .is_some_and(|age| age > STDERR_KEEP);
        if old {
            // 使用中などで消せなくても、次の起動でまた試す
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// 標準エラー出力の終わりの部分 (最大 600 文字)。先に利用者のフォルダを置き換える (途中で切れると置き換えられない)。
/// 引数の誤りのときは後ろに使い方の全文が続くので、そこは落として理由を残す。
pub fn stderr_tail(stderr: &str, profile: &str) -> String {
    // NUL があると、メッセージの窓がそこで切れる
    let text = stderr.replace("\r\n", "\n").replace('\0', "");
    let text = match text.find("\n\nvcclient-server: ") {
        Some(usage) => &text[..usage],
        None => &text,
    };
    let text = redact(text.trim(), profile);
    let skip = text.chars().count().saturating_sub(STDERR_CHARS);
    text.chars().skip(skip).collect()
}

/// サーバに渡す引数から、ログのフォルダを求める (サーバの既定と同じ)。
pub fn log_dir(args: &[OsString]) -> PathBuf {
    let value = |name: &str| {
        args.windows(2)
            .rev()
            .find(|pair| pair[0] == name)
            .map(|pair| PathBuf::from(&pair[1]))
    };
    value("--log-dir")
        .or_else(|| value("--data-dir").map(|d| d.join("logs")))
        .unwrap_or_else(|| PathBuf::from(r"%APPDATA%\vcclient\logs"))
}

/// メッセージの窓に出す文章: 原因、ログの場所、次にすること。
pub fn message(failure: &Failure, language: Language, logs: &Path, profile: &str) -> String {
    let ja = language == Language::Japanese;
    let path = |p: &Path| redact(&p.display().to_string(), profile);
    let (cause, next) = match failure {
        Failure::NoWebView2 if ja => (
            "WebView2 ランタイムがないため、ウィンドウを表示できません。".to_string(),
            format!(
                "{WEBVIEW2_URL} から「Evergreen」版を入れて、もう一度起動してください。ウィンドウを使わない場合は、vcclient-server.exe を起動してブラウザで http://127.0.0.1:18888/ を開きます。"
            ),
        ),
        Failure::NoWebView2 => (
            "The WebView2 runtime is missing, so the window cannot be shown.".to_string(),
            format!(
                "Install the \"Evergreen\" runtime from {WEBVIEW2_URL} and start again. Without the window: run vcclient-server.exe and open http://127.0.0.1:18888/ in a browser."
            ),
        ),
        Failure::Cpu(missing) if ja => (
            format!(
                "この CPU は {} に対応していないため、変換エンジンが動きません。",
                missing.join("、")
            ),
            "AVX2、FMA、F16C に対応した CPU の PC で使ってください。仮想マシンの場合は、CPU の機能が隠されていないか設定を確認してください。".to_string(),
        ),
        Failure::Cpu(missing) => (
            format!(
                "This CPU does not support {}, which the conversion engine needs.",
                missing.join(", ")
            ),
            "Use a PC whose CPU has AVX2, FMA and F16C. In a virtual machine, check that the CPU features are passed through.".to_string(),
        ),
        Failure::ServerMissing(server) if ja => (
            format!("{} がありません。", path(server)),
            "ZIP をすべて展開するか、インストールし直して、vcclient-app.exe と vcclient-server.exe を同じフォルダに置いてください。セキュリティ ソフトが削除した場合は、その記録を確認してください。".to_string(),
        ),
        Failure::ServerMissing(server) => (
            format!("{} was not found.", path(server)),
            "Extract the whole ZIP or install again, so that vcclient-app.exe and vcclient-server.exe are in the same folder. If security software removed the file, check its history.".to_string(),
        ),
        Failure::Spawn(server, error) if ja => (
            format!("{} を起動できません: {}", path(server), redact(error, profile)),
            "セキュリティ ソフトの記録を確認してください。問題がなければ、インストールし直してください。".to_string(),
        ),
        Failure::Spawn(server, error) => (
            format!("{} could not be started: {}", path(server), redact(error, profile)),
            "Check the history of your security software. If it shows nothing, install again.".to_string(),
        ),
        Failure::ServerExited(status, stderr) => {
            let tail = stderr_tail(stderr, profile);
            let detail = if tail.is_empty() {
                String::new()
            } else {
                format!("\n\n{tail}")
            };
            if ja {
                (
                    format!("サーバが起動の途中で終了しました ({status})。{detail}"),
                    "上の内容とログを確認してください。vcclient-server.exe をターミナルから実行すると、出力をすべて読めます。".to_string(),
                )
            } else {
                (
                    format!("The server stopped while starting ({status}).{detail}"),
                    "Check the output above and the log. Running vcclient-server.exe from a terminal shows everything it prints.".to_string(),
                )
            }
        }
        Failure::NotAnswering(seconds) if ja => (
            format!("サーバが {seconds} 秒たっても応答しないため、終了しました。"),
            "もう一度起動してください。繰り返す場合は、ログを確認し、GPU のドライバを更新してください。".to_string(),
        ),
        Failure::NotAnswering(seconds) => (
            format!("The server did not answer within {seconds} seconds and was stopped."),
            "Start again. If it keeps happening, check the log and update the GPU driver.".to_string(),
        ),
        Failure::Window(error) if ja => (
            format!("ウィンドウを作れませんでした: {}", redact(error, profile)),
            format!("{WEBVIEW2_URL} から WebView2 ランタイムを入れ直してください。"),
        ),
        Failure::Window(error) => (
            format!("The window could not be created: {}", redact(error, profile)),
            format!("Reinstall the WebView2 runtime from {WEBVIEW2_URL}."),
        ),
    };
    let logs = path(logs);
    if ja {
        format!("{cause}\n\nログのフォルダ: {logs}\n\n次の手順: {next}")
    } else {
        format!("{cause}\n\nLog folder: {logs}\n\nNext step: {next}")
    }
}

#[cfg(windows)]
pub use windows::{check_environment, report, start_server};

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        time::{Instant, SystemTime},
    };

    /// サーバがウィンドウを開くまで待つ時間。
    const READY_TIMEOUT: Duration = Duration::from_secs(90);

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(
            window: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            kind: u32,
        ) -> i32;
    }

    pub fn report(failure: &Failure) {
        // SAFETY: 引数はなく、値を返すだけ。
        let language = Language::from_langid(unsafe { GetUserDefaultUILanguage() });
        let profile = std::env::var("USERPROFILE").unwrap_or_default();
        let args: Vec<OsString> = std::env::args_os().skip(1).collect();
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let text = wide(&message(failure, language, &log_dir(&args), &profile));
        let caption = wide("Realtime Voice Changer Client");
        const MB_ICONERROR: u32 = 0x10;
        const MB_SETFOREGROUND: u32 = 0x1_0000;
        // SAFETY: 文字列は NUL で終わり、呼び出しの間は生きている。親ウィンドウはない。
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                caption.as_ptr(),
                MB_ICONERROR | MB_SETFOREGROUND,
            );
        }
    }

    /// ウィンドウとサーバを動かせる PC か。
    pub fn check_environment() -> Result<(), Failure> {
        if tauri::webview_version().map_or(true, |v| v.is_empty()) {
            return Err(Failure::NoWebView2);
        }
        #[cfg(target_arch = "x86_64")]
        {
            let missing = missing_cpu_features(
                std::arch::is_x86_feature_detected!("avx2"),
                std::arch::is_x86_feature_detected!("fma"),
                std::arch::is_x86_feature_detected!("f16c"),
            );
            if !missing.is_empty() {
                return Err(Failure::Cpu(missing));
            }
        }
        Ok(())
    }

    /// 隣の `vcclient-server` を `--gui` 付きで立ち上げ、ウィンドウが開くまで見届ける。
    pub fn start_server() -> Result<(), Failure> {
        let me = std::env::current_exe()
            .map_err(|e| Failure::Spawn(PathBuf::from("vcclient-server.exe"), e.to_string()))?;
        let server = me.with_file_name("vcclient-server.exe");
        if !server.is_file() {
            return Err(Failure::ServerMissing(server));
        }
        let temp = std::env::temp_dir();
        let ready = temp.join(format!("vcclient-ready-{}", std::process::id()));
        let _ = std::fs::remove_file(&ready);
        // 知らせのファイルを作れない TEMP では、動いているサーバを時間切れで止めてはいけない
        let can_signal =
            std::fs::File::create_new(&ready).is_ok() && std::fs::remove_file(&ready).is_ok();
        // 標準エラー出力はファイルに受ける。パイプにすると、このプロセスが終わったあとのサーバの出力が失敗する
        // サーバは終わるまで書き続けるので、起動ごとに別のファイルにして、古いものを消す
        remove_old_stderr_files(&temp, SystemTime::now());
        let errors = temp.join(stderr_file_name(std::process::id()));
        // 作れなかったときは読まない (前の起動の内容を見せないように)
        let (stderr, errors) = match std::fs::File::create(&errors) {
            Ok(file) => (Stdio::from(file), Some(errors)),
            Err(_) => (Stdio::null(), None),
        };
        let mut child = Command::new(&server)
            .arg("--gui")
            .arg("--gui-app")
            .arg(&me)
            .args(std::env::args_os().skip(1))
            .env(READY_FILE_ENV, &ready)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(stderr)
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: コンソールの窓を作らない
            .spawn()
            .map_err(|e| Failure::Spawn(server.clone(), e.to_string()))?;
        let started = Instant::now();
        let result = loop {
            if ready.exists() {
                break Ok(());
            }
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break Ok(()),
                Ok(Some(status)) => {
                    let bytes = errors
                        .as_ref()
                        .and_then(|path| std::fs::read(path).ok())
                        .unwrap_or_default();
                    break Err(Failure::ServerExited(
                        status.to_string(),
                        String::from_utf8_lossy(&bytes).into_owned(),
                    ));
                }
                _ if started.elapsed() > READY_TIMEOUT => {
                    if !can_signal {
                        break Ok(());
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(Failure::NotAnswering(READY_TIMEOUT.as_secs()));
                }
                _ => std::thread::sleep(Duration::from_millis(100)),
            }
        };
        let _ = std::fs::remove_file(&ready);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROFILE: &str = r"C:\Users\taro";

    #[test]
    fn language_follows_the_primary_language_id() {
        assert_eq!(Language::from_langid(0x0411), Language::Japanese);
        assert_eq!(Language::from_langid(0x0409), Language::English);
        assert_eq!(Language::from_langid(0x0412), Language::English);
    }

    #[test]
    fn lists_only_missing_cpu_features() {
        assert!(missing_cpu_features(true, true, true).is_empty());
        assert_eq!(missing_cpu_features(false, true, false), ["AVX2", "F16C"]);
    }

    #[test]
    fn redacts_the_profile_in_every_spelling() {
        let text = r#"C:\Users\taro\a c:/users/TARO/b "C:\\Users\\Taro\\c" C:\Users\tarou\d"#;
        assert_eq!(
            redact(text, PROFILE),
            r#"%USERPROFILE%\a %USERPROFILE%/b "%USERPROFILE%\\c" C:\Users\tarou\d"#
        );
        assert_eq!(redact("C:\\x", ""), "C:\\x");
        assert_eq!(redact("C:\\x", "C:\\"), "C:\\x");
    }

    #[test]
    fn keeps_the_last_600_characters_without_splitting_japanese() {
        let stderr = format!("{}\r\n起動できません: 終わり\r\n", "あ".repeat(1000));
        let tail = stderr_tail(&stderr, PROFILE);
        assert_eq!(tail.chars().count(), 600);
        assert!(tail.ends_with("起動できません: 終わり"));
        // 切る位置にあったパスも、置き換えてから切る
        let stderr = format!(r"{PROFILE}\secret {}", "x".repeat(590));
        assert!(!stderr_tail(&stderr, PROFILE).contains("taro"));
    }

    #[test]
    fn drops_the_usage_text_after_an_argument_error() {
        let stderr = "不明なオプション: --x\n\nvcclient-server: 説明\n使い方: ...";
        assert_eq!(stderr_tail(stderr, PROFILE), "不明なオプション: --x");
    }

    #[test]
    fn removes_nul_characters_that_would_cut_the_message() {
        assert_eq!(
            stderr_tail("\0\0起動\0できません\n", PROFILE),
            "起動できません"
        );
    }

    #[test]
    fn deletes_only_day_old_stderr_files_of_this_program() {
        let folder =
            std::env::temp_dir().join(format!("vcclient-stderr-test-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let ours = folder.join(stderr_file_name(123));
        let others = [
            "vcclient-server-stderr-.log",
            "vcclient-server-stderr-12a.log",
            "vcclient-server-stderr-1.log.bak",
            "other.log",
        ]
        .map(|name| folder.join(name));
        for file in others.iter().chain([&ours]) {
            std::fs::write(file, "x").unwrap();
        }
        let now = std::time::SystemTime::now();
        remove_old_stderr_files(&folder, now);
        assert!(ours.exists());
        remove_old_stderr_files(&folder, now + STDERR_KEEP + Duration::from_secs(60));
        assert!(!ours.exists());
        assert!(others.iter().all(|file| file.exists()));
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn log_folder_follows_the_server_options() {
        let args = |a: &[&str]| a.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(log_dir(&args(&[])), Path::new(r"%APPDATA%\vcclient\logs"));
        assert_eq!(
            log_dir(&args(&["--data-dir", "data"])),
            Path::new("data").join("logs")
        );
        assert_eq!(
            log_dir(&args(&["--log-dir", "logs", "--data-dir", "data"])),
            Path::new("logs")
        );
    }

    #[test]
    fn every_message_names_the_log_folder_and_next_step_without_the_user_name() {
        let server = PathBuf::from(PROFILE).join("vcclient-server.exe");
        let inside = format!(r"{PROFILE}\model.pth is broken");
        let failures = [
            Failure::NoWebView2,
            Failure::Cpu(vec!["AVX2"]),
            Failure::ServerMissing(server.clone()),
            Failure::Spawn(server, inside.clone()),
            Failure::ServerExited("exit code: 1".into(), inside.clone()),
            Failure::NotAnswering(90),
            Failure::Window(inside),
        ];
        let logs = PathBuf::from(PROFILE).join("logs");
        for failure in &failures {
            for (language, folder, next) in [
                (Language::Japanese, "ログのフォルダ: ", "次の手順: "),
                (Language::English, "Log folder: ", "Next step: "),
            ] {
                let text = message(failure, language, &logs, PROFILE);
                assert!(
                    text.contains(folder) && text.contains(next),
                    "{failure:?}: {text}"
                );
                assert!(!text.contains("taro"), "{failure:?}: {text}");
            }
        }
    }
}
