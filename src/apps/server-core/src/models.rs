//! モデルの保管庫。データディレクトリの下に、モデルごとのフォルダ (スロット) を持つ:
//!
//! ```text
//! models/<id>/model.pth     本体 (必須)
//!             model.index   index (任意。faiss の IVF Flat、768 次元)
//!             icon          アイコン画像 (任意。PNG / JPEG / WebP。種類は meta.json の icon_type)
//!             meta.json     情報と、このモデルの設定
//! ```
//!
//! サンプルレートと F0 の有無は取り込み時に .pth から読む (自作ローダ。pickle のコードは実行しない)。
//! id は英数字と `-` `_` だけからなる文字列で、パスの部品として使う前に必ず検証する。
//! ファイルの差し替えは「一時ファイルに書く → 検査 → rename」で行い、失敗時は何も残さない。
use crate::{
    error::{ServerCoreError, ServerCoreResult},
    settings::{Ignored, ModelSettings, lenient},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// index が持つべき特徴の次元 (HuBERT base の出力)。
pub const INDEX_DIM: u32 = 768;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ModelMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// .pth から読んだ値。
    pub sample_rate: u32,
    pub has_f0: bool,
    pub n_speakers: u32,
    pub file_bytes: u64,
    /// 取り込み時刻 (UNIX 秒)。
    pub created_unix: u64,
    #[serde(default)]
    pub has_index: bool,
    #[serde(default)]
    pub index_bytes: u64,
    /// index に入っているベクトルの数。
    #[serde(default)]
    pub index_vectors: u64,
    /// index のリスト (クラスタ) の数。
    #[serde(default)]
    pub index_lists: u64,
    /// エンジンが index を読み込んだときに使うメモリ (バイト。ほぼファイルの大きさ)。
    #[serde(default)]
    pub index_memory_bytes: u64,
    /// index を登録 / 差し替え / 削除するたびに増える (動作中のエンジンへの反映の判定用)。
    #[serde(default)]
    pub index_rev: u64,
    #[serde(default)]
    pub has_icon: bool,
    /// "image/png" / "image/jpeg" / "image/webp"。
    #[serde(default)]
    pub icon_type: Option<String>,
    /// アイコンを差し替える / 消すたびに増える (GUI のキャッシュ回避用)。
    #[serde(default)]
    pub icon_rev: u64,
    /// このモデルの設定。
    #[serde(default)]
    pub settings: ModelSettings,
    /// サンプルとして取得したモデルなら、サンプルの ID (利用者が取り込んだモデルは null)。
    #[serde(default)]
    pub sample: Option<String>,
    /// 利用規約の URL とクレジット (サンプルのモデル。それ以外は null)。
    #[serde(default)]
    pub terms_url: Option<String>,
    #[serde(default)]
    pub credit: Option<String>,
}

/// meta.json を読む。設定の使えない項目は既定値にして、モデルは一覧に残す。
pub(crate) fn parse_meta(text: &str) -> serde_json::Result<(ModelMeta, Ignored)> {
    let mut value: serde_json::Value = serde_json::from_str(text)?;
    let mut keys = Vec::new();
    let mut settings = None;
    if let Some(object) = value.as_object_mut() {
        keys = object.keys().cloned().collect();
        settings = object.remove("settings");
    }
    let mut meta: ModelMeta = serde_json::from_value(value)?;
    let mut ignored = Ignored::default();
    let known = serde_json::to_value(&meta)?;
    ignored.unknown = keys
        .into_iter()
        .filter(|k| known.get(k).is_none())
        .collect();
    if let Some(stored) = settings {
        let speakers = Some(meta.n_speakers).filter(|&n| n > 0);
        meta.settings = lenient(
            &stored,
            "settings",
            |s: &ModelSettings| s.validate(speakers).is_ok(),
            &mut ignored,
        );
    }
    Ok((meta, ignored))
}

pub struct ModelStore {
    root: PathBuf,
    tmp: PathBuf,
    /// meta.json の読み替え (読む → 変える → 書く) を直列にする。
    lock: Mutex<()>,
    /// 一覧が変わるたびに増える (取り込み・編集・削除)。
    rev: std::sync::atomic::AtomicU64,
    /// meta.json の使えない項目のうち、警告を出し済みのもの (一覧のたびに繰り返さない)。
    warned: Mutex<HashSet<String>>,
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn slug(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while s.contains("--") {
        s = s.replace("--", "-");
    }
    let s: String = s.trim_matches('-').chars().take(40).collect();
    let s = s.trim_end_matches('-');
    if s.is_empty() {
        "model".into()
    } else if reserved_on_windows(s) {
        format!("model-{s}")
    } else {
        s.into()
    }
}

/// Windows が装置の名前として予約している名前 (小文字で渡す)。この名前のフォルダは、エクスプローラーなどから扱えない。
fn reserved_on_windows(name: &str) -> bool {
    matches!(name, "con" | "prn" | "aux" | "nul")
        || ["com", "lpt"].iter().any(|port| {
            name.strip_prefix(port)
                .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
        })
}

fn nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// 一時ファイルとフォルダの名前に付ける、このプロセスの中で重ならない接尾辞 (`<pid>-<時刻>-<連番>`)。
/// 時計の刻みが粗い OS では、続けて呼ぶと時刻だけでは重なりうる。
fn unique_suffix() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!(
        "{}-{}-{}",
        std::process::id(),
        nanos(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

/// 取り込みの途中のフォルダの名前か (`.import-` のあとが数字と `-` だけ)。
pub(crate) fn is_import_staging(name: &str) -> bool {
    name.strip_prefix(".import-")
        .is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit() || b == b'-'))
}

/// 取り込みの途中で落ちた残骸のうち、古いものを消す (モデル本体の複製なので 1 つで数十〜数百 MB ある)。
/// 新しいものは、同じ置き場を使っているほかのプロセスが取り込んでいる途中かもしれないので残す。
fn remove_stale_imports(root: &Path, now: SystemTime) {
    const STALE: std::time::Duration = std::time::Duration::from_secs(3600);
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for e in entries.flatten() {
        // metadata はリンクをたどらない。リンクなら触らない
        let stale = e.metadata().is_ok_and(|m| {
            m.is_dir()
                && m.modified()
                    .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > STALE))
        });
        if stale && e.file_name().to_str().is_some_and(is_import_staging) {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// ほかのプログラムがファイルを開いている間だけ起きる失敗か (Windows のウイルス対策ソフトや同期ソフト)。
/// 5: アクセス拒否、32: 共有違反、33: ロック違反。
fn is_transient(e: &std::io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33))
}

/// `transient` な失敗なら、少し待って繰り返す (合計で約 0.5 秒まで)。
fn with_retry<T>(
    transient: impl Fn(&std::io::Error) -> bool,
    mut action: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    for wait_ms in [10, 20, 40, 80, 160, 200] {
        match action() {
            Err(e) if transient(&e) => {
                std::thread::sleep(std::time::Duration::from_millis(wait_ms));
            }
            result => return result,
        }
    }
    action()
}

/// 一時ファイルに書いてから rename する (途中で落ちても壊れたファイルが残らない)。
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".tmp-{}", unique_suffix()));
    let tmp = PathBuf::from(tmp);
    let result = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        with_retry(is_transient, || fs::rename(&tmp, path))
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// 画像の種類を先頭バイトで判定する (拡張子や申告は見ない)。PNG / JPEG / WebP 以外は None (SVG などは不可)。
pub fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// index ファイルを検査する (エンジンと同じ読み取り処理。ベクトル本体は読まない): faiss の IVF Flat、768 次元、L2、
/// リスト表とファイルの大きさが合っていること、空でないこと。戻り値: ベクトル数・リスト数・読み込んだときのメモリ量。
pub fn check_index(path: &Path) -> ServerCoreResult<rvcn::IndexInfo> {
    rvcn::probe_index(path).map_err(|e| match e {
        rvcn::Error::Load(m) => ServerCoreError::invalid(format!("not a usable index file: {m}")),
        other => other.into(),
    })
}

impl ModelStore {
    /// `data_dir/models` を使う (無ければ作る)。一時ファイルは `data_dir/tmp` (起動時に空にする)。
    pub fn open(data_dir: &Path) -> ServerCoreResult<ModelStore> {
        let root = data_dir.join("models");
        fs::create_dir_all(&root).map_err(|e| ServerCoreError::io("create models directory", e))?;
        let root = root
            .canonicalize()
            .map_err(|e| ServerCoreError::io("resolve models directory", e))?;
        let tmp = data_dir.join("tmp");
        fs::create_dir_all(&tmp)
            .map_err(|e| ServerCoreError::io("create temporary directory", e))?;
        let tmp = tmp
            .canonicalize()
            .map_err(|e| ServerCoreError::io("resolve temporary directory", e))?;
        // 前回の残り (中断されたアップロードと取り込み) を消す。名前はこのプログラムが付けたものだけ
        if let Ok(entries) = fs::read_dir(&tmp) {
            for e in entries.flatten() {
                if e.file_name()
                    .to_str()
                    .is_some_and(|n| n.starts_with("upload-"))
                {
                    let _ = fs::remove_file(e.path());
                }
            }
        }
        remove_stale_imports(&root, SystemTime::now());
        Ok(ModelStore {
            root,
            tmp,
            lock: Mutex::new(()),
            rev: std::sync::atomic::AtomicU64::new(0),
            warned: Mutex::new(HashSet::new()),
        })
    }

    /// 一覧の版 (取り込み・編集・削除のたびに増える)。
    pub fn rev(&self) -> u64 {
        self.rev.load(std::sync::atomic::Ordering::Relaxed)
    }
    fn touch(&self) {
        self.rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }

    /// meta.json の読み替えを止めておく (データの初期化の間)。
    pub(crate) fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        self.lock.lock().unwrap()
    }

    /// アップロードを受けるための一時ファイルの場所 (保管庫と同じファイルシステム上。確定は rename)。
    pub fn temp_path(&self) -> PathBuf {
        self.tmp.join(format!("upload-{}", unique_suffix()))
    }

    fn dir(&self, id: &str) -> ServerCoreResult<PathBuf> {
        if !valid_id(id) {
            return Err(ServerCoreError::invalid(
                "model id may contain only letters, digits, '-' and '_' (1..64 characters)",
            ));
        }
        Ok(self.root.join(id))
    }

    pub fn model_path(&self, id: &str) -> ServerCoreResult<PathBuf> {
        let path = self.dir(id)?.join("model.pth");
        if !path.is_file() {
            return Err(ServerCoreError::not_found(format!(
                "model '{id}' does not exist"
            )));
        }
        Ok(path)
    }

    /// index があればその場所。
    pub fn index_path(&self, id: &str) -> ServerCoreResult<Option<PathBuf>> {
        let meta = self.get(id)?;
        let path = self.dir(id)?.join("model.index");
        Ok((meta.has_index && path.is_file()).then_some(path))
    }

    pub fn get(&self, id: &str) -> ServerCoreResult<ModelMeta> {
        let path = self.dir(id)?.join("meta.json");
        let text = fs::read_to_string(&path)
            .map_err(|_| ServerCoreError::not_found(format!("model '{id}' does not exist")))?;
        let (meta, ignored) = parse_meta(&text).map_err(|e| {
            ServerCoreError::new("internal", format!("meta.json of '{id}' is broken: {e}"))
        })?;
        self.warn_once(id, "unknown keys ignored", ignored.unknown);
        self.warn_once(id, "invalid values replaced by defaults", ignored.invalid);
        Ok(meta)
    }

    fn warn_once(&self, id: &str, what: &str, mut keys: Vec<String>) {
        {
            let mut warned = self.warned.lock().unwrap();
            keys.retain(|k| warned.insert(format!("{id}/{what}/{k}")));
        }
        if !keys.is_empty() {
            crate::log_warn!("model", "meta.json of {id:?}: {what} keys={keys:?}");
        }
    }

    fn put(&self, meta: &ModelMeta) -> ServerCoreResult<()> {
        let path = self.dir(&meta.id)?.join("meta.json");
        write_atomic(&path, &serde_json::to_vec_pretty(meta).unwrap())
            .map_err(|e| ServerCoreError::io("write meta.json", e))
    }

    /// meta.json を読み、変え、書く。
    fn modify(
        &self,
        id: &str,
        f: impl FnOnce(&mut ModelMeta, &Path) -> ServerCoreResult<()>,
    ) -> ServerCoreResult<ModelMeta> {
        let _guard = self.lock.lock().unwrap();
        let mut meta = self.get(id)?;
        let dir = self.dir(id)?;
        f(&mut meta, &dir)?;
        self.put(&meta)?;
        self.touch();
        Ok(meta)
    }

    /// 取り込み時刻順。壊れたフォルダは飛ばす。
    pub fn list(&self) -> ServerCoreResult<Vec<ModelMeta>> {
        let mut out = Vec::new();
        for entry in
            fs::read_dir(&self.root).map_err(|e| ServerCoreError::io("read models directory", e))?
        {
            let Ok(entry) = entry else { continue };
            let name = entry.file_name();
            let Some(id) = name.to_str() else { continue };
            if !valid_id(id) {
                continue;
            }
            if let Ok(meta) = self.get(id) {
                out.push(meta);
            }
        }
        out.sort_by(|a, b| (a.created_unix, &a.id).cmp(&(b.created_unix, &b.id)));
        Ok(out)
    }

    fn new_id(&self, name: &str) -> String {
        let base = slug(name);
        if !self.root.join(&base).exists() {
            return base;
        }
        (2..)
            .map(|n| format!("{base}-{n}"))
            .find(|id| !self.root.join(id).exists())
            .unwrap()
    }

    fn check_name(name: &str) -> ServerCoreResult<&str> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 100 {
            return Err(ServerCoreError::invalid(
                "model name must be 1..100 characters",
            ));
        }
        Ok(name)
    }

    /// 一時フォルダに置いてから検査し、問題なければ改名して確定する。失敗時は何も残さない。
    fn finish_import(
        &self,
        name: &str,
        place: impl FnOnce(&Path) -> ServerCoreResult<()>,
    ) -> ServerCoreResult<ModelMeta> {
        let name = Self::check_name(name)?;
        let tmp = self.root.join(format!(".import-{}", unique_suffix()));
        fs::create_dir(&tmp).map_err(|e| ServerCoreError::io("create import directory", e))?;
        let result: ServerCoreResult<ModelMeta> = (|| {
            let file = tmp.join("model.pth");
            place(&file)?;
            let info = rvcn::probe_model(&file).map_err(|e| {
                ServerCoreError::invalid(format!("not a supported RVC v2 model: {}", e.message()))
            })?;
            let bytes = fs::metadata(&file)
                .map_err(|e| ServerCoreError::io("stat model", e))?
                .len();
            let _guard = self.lock.lock().unwrap();
            let id = self.new_id(name);
            let meta = ModelMeta {
                id: id.clone(),
                name: name.to_string(),
                description: String::new(),
                sample_rate: info.sample_rate,
                has_f0: info.has_f0,
                n_speakers: info.n_speakers,
                file_bytes: bytes,
                created_unix: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
                has_index: false,
                index_bytes: 0,
                index_vectors: 0,
                index_lists: 0,
                index_memory_bytes: 0,
                index_rev: 0,
                has_icon: false,
                icon_type: None,
                icon_rev: 0,
                settings: ModelSettings::default(),
                sample: None,
                terms_url: None,
                credit: None,
            };
            fs::write(
                tmp.join("meta.json"),
                serde_json::to_vec_pretty(&meta).unwrap(),
            )
            .map_err(|e| ServerCoreError::io("write meta.json", e))?;
            fs::rename(&tmp, self.root.join(&id))
                .map_err(|e| ServerCoreError::io("finalize import", e))?;
            Ok(meta)
        })();
        self.touch();
        match &result {
            Ok(m) => crate::log_info!(
                "model",
                "imported id={:?} name={:?} sample_rate={} f0={} speakers={} bytes={}",
                m.id,
                m.name,
                m.sample_rate,
                m.has_f0,
                m.n_speakers,
                m.file_bytes
            ),
            Err(e) => {
                crate::log_warn!(
                    "model",
                    "import refused code={} message={:?}",
                    e.code,
                    e.message
                );
                let _ = fs::remove_dir_all(&tmp);
            }
        }
        result
    }

    /// サーバ側のファイルを複製して取り込む。呼び出し側 (REST 層) が、読んでよい場所かどうかを先に確認すること。
    pub fn import_file(&self, source: &Path, name: &str) -> ServerCoreResult<ModelMeta> {
        if !source.is_file() {
            return Err(ServerCoreError::not_found(format!(
                "file not found: {}",
                source.display()
            )));
        }
        self.finish_import(name, |dest| {
            fs::copy(source, dest)
                .map(|_| ())
                .map_err(|e| ServerCoreError::io("copy model", e))
        })
    }

    /// [`temp_path`](Self::temp_path) に受けたアップロードを取り込む (移動)。成否にかかわらず一時ファイルは残らない。
    pub fn import_temp(&self, temp: &Path, name: &str) -> ServerCoreResult<ModelMeta> {
        let result = self.finish_import(name, |dest| {
            fs::rename(temp, dest).map_err(|e| ServerCoreError::io("move uploaded model", e))
        });
        let _ = fs::remove_file(temp);
        result
    }

    /// メモリ上の内容を取り込む。
    pub fn import_bytes(&self, bytes: &[u8], name: &str) -> ServerCoreResult<ModelMeta> {
        self.finish_import(name, |dest| {
            let mut f =
                fs::File::create(dest).map_err(|e| ServerCoreError::io("create model file", e))?;
            f.write_all(bytes)
                .map_err(|e| ServerCoreError::io("write model file", e))
        })
    }

    /// 名前と説明の編集。
    pub fn update_info(
        &self,
        id: &str,
        name: Option<&str>,
        description: Option<&str>,
    ) -> ServerCoreResult<ModelMeta> {
        let name = name.map(Self::check_name).transpose()?;
        if description.is_some_and(|d| d.chars().count() > 2000) {
            return Err(ServerCoreError::invalid(
                "description is too long (max 2000 characters)",
            ));
        }
        self.modify(id, |meta, _| {
            if let Some(n) = name {
                meta.name = n.to_string();
            }
            if let Some(d) = description {
                meta.description = d.to_string();
            }
            Ok(())
        })
    }

    /// このモデルの設定を保存する。
    pub fn set_settings(&self, id: &str, settings: &ModelSettings) -> ServerCoreResult<ModelMeta> {
        self.modify(id, |meta, _| {
            settings.validate(Some(meta.n_speakers))?;
            meta.settings = settings.clone();
            Ok(())
        })
    }

    /// 検査済みの一時ファイルを index として確定する (差し替え可)。
    fn install_index(&self, id: &str, staged: &Path) -> ServerCoreResult<ModelMeta> {
        let result = (|| {
            let info = check_index(staged)?;
            let bytes = fs::metadata(staged)
                .map_err(|e| ServerCoreError::io("stat index", e))?
                .len();
            self.modify(id, |meta, dir| {
                fs::rename(staged, dir.join("model.index"))
                    .map_err(|e| ServerCoreError::io("store index", e))?;
                meta.has_index = true;
                meta.index_bytes = bytes;
                meta.index_vectors = info.vectors;
                meta.index_lists = info.lists;
                meta.index_memory_bytes = info.memory_bytes;
                meta.index_rev += 1;
                Ok(())
            })
        })();
        let _ = fs::remove_file(staged); // 失敗時の後始末 (成功時はもう無い)
        result
    }

    /// [`temp_path`](Self::temp_path) に受けたアップロードを index にする (移動)。合わないファイルなら何も変えない。
    pub fn set_index_temp(&self, id: &str, temp: &Path) -> ServerCoreResult<ModelMeta> {
        if let Err(e) = self.get(id) {
            let _ = fs::remove_file(temp);
            return Err(e);
        }
        self.install_index(id, temp)
    }

    /// サーバ側のファイルを複製して index にする。読んでよい場所かどうかは呼び出し側が先に確認すること。
    pub fn set_index_file(&self, id: &str, source: &Path) -> ServerCoreResult<ModelMeta> {
        self.get(id)?;
        if !source.is_file() {
            return Err(ServerCoreError::not_found(format!(
                "file not found: {}",
                source.display()
            )));
        }
        check_index(source)?; // 大きな複製の前に弾く
        let staged = self.temp_path();
        fs::copy(source, &staged).map_err(|e| {
            let _ = fs::remove_file(&staged);
            ServerCoreError::io("copy index", e)
        })?;
        self.install_index(id, &staged)
    }

    pub fn remove_index(&self, id: &str) -> ServerCoreResult<ModelMeta> {
        self.modify(id, |meta, dir| {
            if !meta.has_index {
                return Err(ServerCoreError::not_found("this model has no index"));
            }
            let _ = fs::remove_file(dir.join("model.index"));
            meta.has_index = false;
            meta.index_bytes = 0;
            meta.index_vectors = 0;
            meta.index_lists = 0;
            meta.index_memory_bytes = 0;
            meta.index_rev += 1;
            Ok(())
        })
    }

    /// サンプルとして取得したモデルの出所 (サンプルの ID、利用規約の URL、クレジット) を残す。
    pub fn set_origin(
        &self,
        id: &str,
        sample: &str,
        terms_url: &str,
        credit: &str,
    ) -> ServerCoreResult<ModelMeta> {
        self.modify(id, |meta, _| {
            meta.sample = Some(sample.to_string());
            meta.terms_url = Some(terms_url.to_string());
            meta.credit = Some(credit.to_string());
            Ok(())
        })
    }

    /// アイコンを置く (差し替え可)。PNG / JPEG / WebP だけ。
    pub fn set_icon(&self, id: &str, bytes: &[u8]) -> ServerCoreResult<ModelMeta> {
        let kind = sniff_image(bytes).ok_or_else(|| {
            ServerCoreError::invalid("the icon must be a PNG, JPEG or WebP image")
        })?;
        self.modify(id, |meta, dir| {
            write_atomic(&dir.join("icon"), bytes)
                .map_err(|e| ServerCoreError::io("write icon", e))?;
            meta.has_icon = true;
            meta.icon_type = Some(kind.to_string());
            meta.icon_rev += 1;
            Ok(())
        })
    }

    /// (Content-Type, 中身, icon_rev)。
    pub fn icon(&self, id: &str) -> ServerCoreResult<(String, Vec<u8>, u64)> {
        let meta = self.get(id)?;
        let none = || ServerCoreError::not_found("this model has no icon");
        let kind = meta.icon_type.filter(|_| meta.has_icon).ok_or_else(none)?;
        let bytes = fs::read(self.dir(id)?.join("icon")).map_err(|_| none())?;
        // 保存後に中身が変わっていないことを確かめてから、その種類として返す
        if sniff_image(&bytes) != Some(kind.as_str()) {
            return Err(none());
        }
        Ok((kind, bytes, meta.icon_rev))
    }

    pub fn remove_icon(&self, id: &str) -> ServerCoreResult<ModelMeta> {
        self.modify(id, |meta, dir| {
            if !meta.has_icon {
                return Err(ServerCoreError::not_found("this model has no icon"));
            }
            let _ = fs::remove_file(dir.join("icon"));
            meta.has_icon = false;
            meta.icon_type = None;
            meta.icon_rev += 1;
            Ok(())
        })
    }

    pub fn delete(&self, id: &str) -> ServerCoreResult<()> {
        let result = self.delete_files(id);
        // 消したあとに進める。先に進めると、通知を見て一覧を読み直した側に、消える前のモデルが残り続けることがある
        self.touch();
        result
    }

    fn delete_files(&self, id: &str) -> ServerCoreResult<()> {
        let _guard = self.lock.lock().unwrap();
        let dir = self.dir(id)?;
        if !dir.join("meta.json").is_file() {
            return Err(ServerCoreError::not_found(format!(
                "model '{id}' does not exist"
            )));
        }
        // dir は root 直下の検証済みの名前 (シンボリックリンクなら辿らずリンクだけ消す)
        if fs::symlink_metadata(&dir)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
        {
            return fs::remove_file(&dir).map_err(|e| ServerCoreError::io("delete model", e));
        }
        fs::remove_dir_all(&dir).map_err(|e| ServerCoreError::io("delete model", e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_are_usable_folder_names() {
        for (name, id) in [
            ("Test 48k / F0", "test-48k-f0"),
            ("つくよみちゃん", "model"),
            // 40 文字で切った場所が区切りでも、末尾に - を残さない
            (&format!("{} b", "a".repeat(39)), &"a".repeat(39)),
            // Windows の予約名
            ("CON", "model-con"),
            ("Aux", "model-aux"),
            ("com1", "model-com1"),
            ("LPT9", "model-lpt9"),
            ("console", "console"),
            ("com10", "com10"),
        ] {
            assert_eq!(slug(name), id, "{name}");
            assert!(valid_id(&slug(name)));
        }
    }

    #[test]
    fn transient_failures_are_retried_and_others_are_not() {
        let mut calls = 0;
        let result = with_retry(
            |_| true,
            || {
                calls += 1;
                if calls < 3 {
                    Err(std::io::Error::other("busy"))
                } else {
                    Ok(calls)
                }
            },
        );
        assert_eq!(result.unwrap(), 3);
        let mut calls = 0;
        let result: std::io::Result<()> = with_retry(
            |_| false,
            || {
                calls += 1;
                Err(std::io::Error::other("broken"))
            },
        );
        assert!(result.is_err());
        assert_eq!(calls, 1);
    }

    #[test]
    fn old_leftovers_of_an_interrupted_import_are_removed() {
        let data = std::env::temp_dir().join(format!("vc-leftover-{}", unique_suffix()));
        let models = data.join("models");
        let own = [
            models.join(".import-123-456"),
            models.join(format!(".import-{}", unique_suffix())),
        ];
        let others = [models.join(".import-mine"), models.join("voice")];
        for dir in own.iter().chain(&others) {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("model.pth"), "x").unwrap();
        }
        let store = ModelStore::open(&data).unwrap();
        // 新しいものは、ほかのプロセスが取り込んでいる途中かもしれない
        assert!(own.iter().all(|dir| dir.exists()));
        let later = SystemTime::now() + std::time::Duration::from_secs(2 * 3600);
        remove_stale_imports(&models, later);
        assert!(own.iter().all(|dir| !dir.exists()));
        assert!(others.iter().all(|dir| dir.join("model.pth").exists()));
        // 名前は続けて呼んでも重ならない
        let paths: HashSet<_> = (0..1000).map(|_| store.temp_path()).collect();
        assert_eq!(paths.len(), 1000);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_model_with_unusable_settings_is_still_listed() {
        let data = std::env::temp_dir().join(format!("vc-meta-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let store = ModelStore::open(&data).unwrap();
        let dir = data.join("models/voice");
        fs::create_dir_all(&dir).unwrap();
        let meta = json!({
            "id": "voice", "name": "Voice", "sample_rate": 40000, "has_f0": true,
            "n_speakers": 2, "file_bytes": 100, "created_unix": 1, "added_later": 1,
            "settings": {"pitch_shift": 3, "speaker_id": 2, "protect": "high", "added_later": 1},
        });
        fs::write(dir.join("meta.json"), meta.to_string()).unwrap();
        let expected = ModelSettings {
            pitch_shift: 3.0,
            ..Default::default()
        };
        let list = store.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].settings, expected);
        let (_, ignored) = parse_meta(&meta.to_string()).unwrap();
        assert_eq!(ignored.unknown, ["added_later", "settings.added_later"]);
        assert_eq!(ignored.invalid.len(), 2);
        // 2 回目の一覧では警告の記録が増えない
        let warned = store.warned.lock().unwrap().len();
        assert_eq!(warned, 4);
        store.list().unwrap();
        assert_eq!(store.warned.lock().unwrap().len(), warned);
        let _ = fs::remove_dir_all(&data);
    }
}
