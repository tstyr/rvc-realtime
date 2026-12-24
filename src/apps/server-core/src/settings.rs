//! 設定。2 つに分かれる:
//! - [`ModelSettings`]: モデルごと。モデルのスロット (meta.json) に保存され、モデルを選ぶと読み込まれる。
//! - [`GlobalSettings`]: 全体。データディレクトリ直下の settings.json に保存される。
//!
//! 利用者に見える時間はすべて秒 (`*_sec`、0.01 刻み)。浮動小数の丸めで形状がずれないよう、内部では 10 ms 単位の整数
//! (センチ秒) で持ち、JSON との境界でだけ秒の小数にする。
//! 小数の項目は f64 で持つ (f32 だと 0.33 が JSON で 0.33000001311302185 と出てしまう)。
//! 項目ごとに、即時に反映できるか、エンジンの作り直しが要るかを区別する ([`Effect`])。
use crate::error::{ServerCoreError, ServerCoreResult};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

/// 秒の小数 (JSON) ⇔ 10 ms 単位の整数 (内部)。0.01 の倍数でない値は拒否する。
mod centi {
    use super::duration_centiseconds;
    use serde::{Deserialize, Deserializer, Serializer, de::Error};
    pub fn serialize<S: Serializer>(cs: &u32, s: S) -> Result<S::Ok, S::Error> {
        // 8 / 100.0 は 0.08 に最も近い倍精度値なので、JSON には 0.08 と出る
        s.serialize_f64(*cs as f64 / 100.0)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
        let sec = f64::deserialize(d)?;
        duration_centiseconds(sec).ok_or_else(|| {
            D::Error::custom("a time in seconds must be a non-negative multiple of 0.01")
        })
    }
}

pub(crate) fn duration_centiseconds(sec: f64) -> Option<u32> {
    let scaled = sec * 100.0;
    let cs = scaled.round();
    (sec.is_finite() && (0.0..=1.0e6).contains(&cs) && (scaled - cs).abs() <= 1e-6)
        .then_some(cs as u32)
}

/// モデルごとの設定。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct ModelSettings {
    /// ピッチの移動 (半音)。F0 なしのモデルでは効果なし。 [即時]
    pub pitch_shift: f64,
    /// index 検索の混合率 (0〜1)。0 では検索しない。モデルに index が登録されているときだけ効く。
    /// [即時。ただし GPU バックエンドで 0 とそれ以外をまたぐときは作り直し (0 の間は index なしの最速構成で動かすため)]
    pub index_ratio: f64,
    /// 1 回に変換する長さ (秒)。 [作り直し]
    #[serde(rename = "chunk_sec", with = "centi")]
    pub chunk_cs: u32,
    /// 左の文脈 (秒)。 [作り直し]
    #[serde(rename = "context_sec", with = "centi")]
    pub context_cs: u32,
    /// 話者 ID。CPU は即時、GPU は作り直し。
    pub speaker_id: u32,
    /// 無声部の保護 (0〜0.5。0.5 = 無効)。index 検索が効いていて F0 ありのモデルのときだけ効く:
    /// 無声フレームの特徴を「protect × 検索後 + (1 − protect) × 検索前」にする (0 で検索前に完全に戻す)。 [即時]
    pub protect: f64,
    /// Experimental live HuBERT input shift, in semitone equivalents. Zero bypasses the preprocessor.
    pub live_formant_shift: f64,
    /// Slowly adapt around the selected shift on voiced audio when the worker has spare capacity.
    pub live_formant_adaptive: bool,
    /// 実験機能。乱数とサイン音源の位相を、推論の窓をまたいで続ける (CPU と DirectML)。 [即時]
    pub coherent_chunks: bool,
    /// 実験機能。チャンクの接続位置を、明らかに良い位置があるときだけ動かす。 [即時]
    pub steady_sola: bool,
    /// 無声フレームの F0 を 0 Hz で渡す (CPU と DirectML)。 [即時]
    pub unvoiced_f0: bool,
    /// index の混合率を、近傍までの距離に応じて下げる強さ (0〜1。CPU と DirectML)。 [即時]
    pub adaptive_index: f64,
}

impl Default for ModelSettings {
    fn default() -> Self {
        ModelSettings {
            pitch_shift: 0.0,
            index_ratio: 0.0,
            chunk_cs: 8,
            context_cs: 40,
            speaker_id: 0,
            protect: 0.5,
            live_formant_shift: 0.0,
            live_formant_adaptive: false,
            coherent_chunks: false,
            steady_sola: false,
            unvoiced_f0: false,
            adaptive_index: 0.0,
        }
    }
}

impl ModelSettings {
    pub fn chunk_ms(&self) -> u32 {
        self.chunk_cs * 10
    }
    pub fn context_ms(&self) -> u32 {
        self.context_cs * 10
    }
    pub fn quality(&self) -> rvcn::Quality {
        rvcn::Quality {
            unvoiced_f0: self.unvoiced_f0,
            coherent: self.coherent_chunks,
            steady_sola: self.steady_sola,
            adaptive_index: self.adaptive_index as f32,
        }
    }

    /// `n_speakers`: モデルの話者数 (分かっていれば)。
    pub fn validate(&self, n_speakers: Option<u32>) -> ServerCoreResult<()> {
        if !(-48.0..=48.0).contains(&self.pitch_shift) {
            return Err(ServerCoreError::invalid(
                "pitch_shift must be within -48..48 semitones",
            ));
        }
        if !(0.0..=1.0).contains(&self.index_ratio) {
            return Err(ServerCoreError::invalid("index_ratio must be within 0..1"));
        }
        if !(0.0..=0.5).contains(&self.protect) {
            return Err(ServerCoreError::invalid("protect must be within 0..0.5"));
        }
        if !(-3.0..=3.0).contains(&self.live_formant_shift) {
            return Err(ServerCoreError::invalid(
                "live_formant_shift must be within -3..3",
            ));
        }
        if !(0.0..=1.0).contains(&self.adaptive_index) {
            return Err(ServerCoreError::invalid(
                "adaptive_index must be within 0..1",
            ));
        }
        if !(1..=200).contains(&self.chunk_cs) {
            return Err(ServerCoreError::invalid(
                "chunk_sec must be within 0.01..2.00",
            ));
        }
        if self.context_cs > 1000 {
            return Err(ServerCoreError::invalid(
                "context_sec must be within 0..10.00",
            ));
        }
        if let Some(n) = n_speakers {
            if self.speaker_id >= n {
                return Err(ServerCoreError::invalid(format!(
                    "speaker_id must be below {n} for this model"
                )));
            }
        }
        Ok(())
    }

    pub fn effect(key: &str, gpu_speaker_rebuild: bool) -> Effect {
        match key {
            "chunk_sec" | "context_sec" => Effect::Rebuild,
            "speaker_id" if gpu_speaker_rebuild => Effect::Rebuild,
            _ => Effect::Immediate,
        }
    }
}

/// 全体の設定。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub struct GlobalSettings {
    /// "cpu" / "tensorrt" / "directml" / "metal" [作り直し]
    pub backend: String,
    /// "default" / "fp32" / "fp16" [作り直し]
    pub precision: String,
    /// "rolling" / "full" [作り直し]
    pub f0_mode: String,
    /// CPU スレッド数。 [作り直し]
    pub threads: u32,
    /// スレッドを固定する論理 CPU (空なら固定しない)。 [作り直し]
    pub cpu_affinity: Vec<u32>,
    /// GPU の番号 (null: 既定)。 [作り直し]
    pub gpu_device: Option<u32>,
    /// クロスフェード (秒。chunk_sec より長ければ chunk_sec に丸める)。 [作り直し]
    #[serde(rename = "crossfade_sec", with = "centi")]
    pub crossfade_cs: u32,
    /// SOLA の探索幅 (秒)。 [作り直し]
    #[serde(rename = "sola_sec", with = "centi")]
    pub sola_cs: u32,
    /// 入力 / 出力のゲイン (dB)。 [即時]
    pub input_gain_db: f64,
    pub output_gain_db: f64,
    /// モニタ出力のゲイン (dB)。出力ゲインとは独立 (モニタには出力ゲインを掛けない)。 [即時]
    pub monitor_gain_db: f64,
    /// ノイズゲート: 入力の RMS (10 ms ごと、入力ゲインの後) が `noise_gate_db` 未満の区間を、保持時間 250 ms のあと 0 に
    /// 絞ってから変換する。長く閉じたままなら出力も消す ([`crate::noise_gate`])。話していない間の雑音が
    /// エンジンのような音に変換されるのを防ぐ。 [即時]
    pub noise_gate: bool,
    /// ノイズゲートのしきい値 (dBFS、RMS)。 [即時]
    pub noise_gate_db: f64,
    /// 出力の音量を入力の音量にどこまで合わせるか (0〜1)。0 は合わせない (モデルの出力のまま)、1 は完全に合わせる。
    /// RVC 公式の `1 − rms_mix_rate` に当たる。素通しには効かない。 [即時]
    pub loudness_follow: f64,
    /// 入力の滞留がこれを超えたら古い入力を捨てる (秒)。 [即時]
    #[serde(rename = "max_backlog_sec", with = "centi")]
    pub max_backlog_cs: u32,
    /// 変換せず素通し。 [即時]
    pub passthrough: bool,
    /// 変換が動いている間 (開始〜停止)、システムのアイドルスリープを抑止する。 [即時]
    pub prevent_sleep: bool,
    /// GPU バックエンドのキャッシュ (TensorRT のプランなど) の上限 (GB)。超えたら古いものから消す。0 は使用中のものだけ残す。 [即時]
    pub gpu_cache_max_gb: f64,
}

/// バックエンドの初期値。macOS は Metal (Apple シリコンの CPU だけでは実時間の変換に間に合わない)。ほかは、どの計算機でも動く CPU。
fn default_backend() -> &'static str {
    if cfg!(target_os = "macos") && rvcn::backend_status(rvcn::Backend::Metal).available {
        "metal"
    } else {
        "cpu"
    }
}

impl Default for GlobalSettings {
    fn default() -> Self {
        GlobalSettings {
            backend: default_backend().into(),
            precision: "default".into(),
            f0_mode: "rolling".into(),
            threads: 4,
            cpu_affinity: Vec::new(),
            gpu_device: None,
            crossfade_cs: 5,
            sola_cs: 1,
            input_gain_db: 0.0,
            output_gain_db: 0.0,
            monitor_gain_db: 0.0,
            noise_gate: false,
            noise_gate_db: -50.0,
            loudness_follow: 0.0,
            max_backlog_cs: 40,
            passthrough: false,
            prevent_sleep: true,
            gpu_cache_max_gb: 4.0,
        }
    }
}

impl GlobalSettings {
    pub fn sola_ms(&self) -> u32 {
        self.sola_cs * 10
    }
    pub fn gpu_cache_max_bytes(&self) -> u64 {
        (self.gpu_cache_max_gb * (1u64 << 30) as f64) as u64
    }
    pub fn max_backlog_ms(&self) -> u32 {
        self.max_backlog_cs * 10
    }
    /// クロスフェードはチャンクより長くできない。
    pub fn effective_crossfade_ms(&self, chunk_ms: u32) -> u32 {
        (self.crossfade_cs * 10).min(chunk_ms)
    }

    pub fn validate(&self) -> ServerCoreResult<()> {
        if !(1..=50).contains(&self.crossfade_cs) {
            return Err(ServerCoreError::invalid(
                "crossfade_sec must be within 0.01..0.50",
            ));
        }
        if self.sola_cs > 10 {
            return Err(ServerCoreError::invalid("sola_sec must be within 0..0.10"));
        }
        if !(5..=1000).contains(&self.max_backlog_cs) {
            return Err(ServerCoreError::invalid(
                "max_backlog_sec must be within 0.05..10.00",
            ));
        }
        for (v, what) in [
            (self.input_gain_db, "input_gain_db"),
            (self.output_gain_db, "output_gain_db"),
            (self.monitor_gain_db, "monitor_gain_db"),
        ] {
            if !(-60.0..=24.0).contains(&v) {
                return Err(ServerCoreError::invalid(format!(
                    "{what} must be within -60..24 dB"
                )));
            }
        }
        if !(-100.0..=0.0).contains(&self.noise_gate_db) {
            return Err(ServerCoreError::invalid(
                "noise_gate_db must be within -100..0 dB",
            ));
        }
        if !(0.0..=1.0).contains(&self.loudness_follow) {
            return Err(ServerCoreError::invalid(
                "loudness_follow must be within 0..1",
            ));
        }
        if !(0.0..=1024.0).contains(&self.gpu_cache_max_gb) {
            return Err(ServerCoreError::invalid(
                "gpu_cache_max_gb must be within 0..1024",
            ));
        }
        if rvcn::Backend::from_name(&self.backend).is_none() {
            return Err(ServerCoreError::invalid(
                "backend must be one of cpu / tensorrt / directml / metal",
            ));
        }
        if rvcn::Precision::from_name(&self.precision).is_none() {
            return Err(ServerCoreError::invalid(
                "precision must be one of default / fp32 / fp16",
            ));
        }
        if self.f0_mode != "rolling" && self.f0_mode != "full" {
            return Err(ServerCoreError::invalid("f0_mode must be rolling or full"));
        }
        if self.threads < 1 || self.threads > 64 {
            return Err(ServerCoreError::invalid("threads must be within 1..64"));
        }
        if self.cpu_affinity.len() > 256 || self.cpu_affinity.iter().any(|&c| c > 4095) {
            return Err(ServerCoreError::invalid("cpu_affinity is out of range"));
        }
        Ok(())
    }

    pub fn effect(key: &str) -> Effect {
        match key {
            "input_gain_db" | "output_gain_db" | "monitor_gain_db" | "noise_gate"
            | "noise_gate_db" | "loudness_follow" | "passthrough" | "max_backlog_sec"
            | "prevent_sleep" | "gpu_cache_max_gb" => Effect::Immediate,
            _ => Effect::Rebuild,
        }
    }
}

/// 設定の変更がどう反映されるか。
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    /// 次のブロックから有効。
    Immediate,
    /// エンジンを作り直す (動作中なら作り直しの間は無音)。
    Rebuild,
}

/// `GET /settings` の形: どの項目がどちらに属するかが階層で分かる。
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct SettingsView {
    /// 選択中のモデル (無ければ null)。
    pub model_id: Option<String>,
    /// 選択中のモデルの設定 (モデル未選択なら null)。
    pub model: Option<ModelSettings>,
    pub global: GlobalSettings,
}

/// 設定の項目名 (JSON 上の名前)。
pub fn keys_of<T: Serialize + Default>() -> Vec<String> {
    match serde_json::to_value(T::default()) {
        Ok(Value::Object(m)) => m.keys().cloned().collect(),
        _ => Vec::new(),
    }
}

/// 部分更新を適用した新しい値と、値が変わった項目名を返す。未知の項目・型違いはエラー。
pub fn patched<T: Serialize + DeserializeOwned>(
    current: &T,
    patch: &Map<String, Value>,
) -> ServerCoreResult<(T, Vec<String>)> {
    let before = serde_json::to_value(current)
        .map_err(|e| ServerCoreError::new("internal", e.to_string()))?;
    let mut merged = before.clone();
    for (key, value) in patch {
        if before.get(key).is_none() {
            return Err(ServerCoreError::invalid(format!("unknown setting '{key}'")));
        }
        merged[key] = value.clone();
    }
    let next: T = serde_json::from_value(merged)
        .map_err(|e| ServerCoreError::invalid(format!("invalid settings value: {e}")))?;
    let after =
        serde_json::to_value(&next).map_err(|e| ServerCoreError::new("internal", e.to_string()))?;
    let changed = before
        .as_object()
        .map(|m| {
            m.keys()
                .filter(|k| before[*k] != after[*k])
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    Ok((next, changed))
}

/// ディスク上の設定を読んだときに使えなかった項目の名前。値は持たない (デバイス名などをログに出さないため)。
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Ignored {
    /// この版が知らない項目。
    pub unknown: Vec<String>,
    /// 型か範囲が合わず、既定値にした項目。
    pub invalid: Vec<String>,
}

/// ディスク上の設定 (settings.json / meta.json) を寛容に読む。版が変わって項目が増減しても、ほかの設定は残す。
/// 項目名の一覧は既定値を JSON にしたものから得る。全体が正しくなければ既定値に 1 項目ずつ重ね、型か範囲が合わない項目だけを捨てるので、
/// 結果は必ず `valid` を満たす。API の入力には使わない (`patched` と `split_patch` は厳密なまま)。
pub(crate) fn lenient<T: Serialize + DeserializeOwned + Default>(
    stored: &Value,
    name: &str,
    valid: impl Fn(&T) -> bool,
    ignored: &mut Ignored,
) -> T {
    let Some(stored) = stored.as_object() else {
        ignored.invalid.push(name.to_string());
        return T::default();
    };
    let Ok(mut merged) = serde_json::to_value(T::default()) else {
        return T::default();
    };
    let path = |key: &str| {
        if name.is_empty() {
            key.to_string()
        } else {
            format!("{name}.{key}")
        }
    };
    let (known, unknown): (Vec<_>, Vec<_>) = stored
        .iter()
        .partition(|(key, _)| merged.get(key).is_some());
    ignored
        .unknown
        .extend(unknown.iter().map(|(key, _)| path(key)));
    // まず全部をまとめて試す。正しいファイルは、項目の順番や組み合わせによらずそのまま読める
    let mut all = merged.clone();
    for (key, value) in &known {
        all[*key] = (*value).clone();
    }
    if let Some(v) = serde_json::from_value::<T>(all).ok().filter(|v| valid(v)) {
        return v;
    }
    for (key, value) in known {
        let mut next = merged.clone();
        next[key] = value.clone();
        if serde_json::from_value::<T>(next.clone()).is_ok_and(|v| valid(&v)) {
            merged = next;
        } else {
            ignored.invalid.push(path(key));
        }
    }
    serde_json::from_value(merged).unwrap_or_default()
}

/// `PATCH /settings` の本文を、モデルごとの項目と全体の項目に分ける。
/// 平らな形 (`{"pitch_shift": 2, "threads": 4}`) と、`GET` と同じ 2 階層 (`{"model": {...}, "global": {...}}`) のどちらも受ける。
pub fn split_patch(patch: &Value) -> ServerCoreResult<(Map<String, Value>, Map<String, Value>)> {
    let obj = patch
        .as_object()
        .ok_or_else(|| ServerCoreError::invalid("settings patch must be a JSON object"))?;
    let model_keys = keys_of::<ModelSettings>();
    let global_keys = keys_of::<GlobalSettings>();
    let (mut model, mut global) = (Map::new(), Map::new());
    for (key, value) in obj {
        match key.as_str() {
            "model" | "global" => {
                let inner = value.as_object().ok_or_else(|| {
                    ServerCoreError::invalid(format!("'{key}' must be a JSON object"))
                })?;
                let (keys, into) = if key == "model" {
                    (&model_keys, &mut model)
                } else {
                    (&global_keys, &mut global)
                };
                for (k, v) in inner {
                    if !keys.contains(k) {
                        return Err(ServerCoreError::invalid(format!(
                            "unknown {key} setting '{k}'"
                        )));
                    }
                    into.insert(k.clone(), v.clone());
                }
            }
            k if model_keys.iter().any(|m| m == k) => {
                model.insert(key.clone(), value.clone());
            }
            k if global_keys.iter().any(|g| g == k) => {
                global.insert(key.clone(), value.clone());
            }
            _ => return Err(ServerCoreError::invalid(format!("unknown setting '{key}'"))),
        }
    }
    Ok((model, global))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn seconds_are_kept_as_exact_multiples_of_10_ms() {
        // 0.01 刻みの全値が、JSON を往復しても同じ整数に戻る (0.07 * 100 = 7.000000000000001 のような誤差を吸収する)
        for cs in 1..=200u32 {
            let text = format!("{{\"chunk_sec\": {}}}", cs as f64 / 100.0);
            let s: ModelSettings = serde_json::from_str(&text).unwrap();
            assert_eq!(s.chunk_cs, cs, "{text}");
            let back = serde_json::to_value(&s).unwrap();
            assert_eq!(
                serde_json::from_value::<ModelSettings>(back)
                    .unwrap()
                    .chunk_cs,
                cs
            );
            // 文字列として書いた小数 (GUI が送る形) でも同じ
            let s: ModelSettings =
                serde_json::from_str(&format!("{{\"chunk_sec\": {}.{:02}}}", cs / 100, cs % 100))
                    .unwrap();
            assert_eq!(s.chunk_cs, cs);
        }
        assert_eq!(
            serde_json::to_string(&ModelSettings::default()).unwrap(),
            r#"{"pitch_shift":0.0,"index_ratio":0.0,"chunk_sec":0.08,"context_sec":0.4,"speaker_id":0,"protect":0.5,"live_formant_shift":0.0,"live_formant_adaptive":false,"coherent_chunks":false,"steady_sola":false,"unvoiced_f0":false,"adaptive_index":0.0}"#
        );
        for bad in ["0.085", "0.0801", "-0.01", "\"0.08\"", "1e300"] {
            assert!(
                serde_json::from_str::<ModelSettings>(&format!("{{\"chunk_sec\": {bad}}}"))
                    .is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn stored_settings_keep_every_usable_key() {
        let global = GlobalSettings {
            threads: 7,
            input_gain_db: -3.5,
            gpu_device: Some(1),
            noise_gate: true,
            ..Default::default()
        };
        let valid = |g: &GlobalSettings| g.validate().is_ok();
        let mut ignored = Ignored::default();
        // すべて正しいファイルはそのまま戻る
        let full = serde_json::to_value(&global).unwrap();
        assert_eq!(lenient(&full, "global", valid, &mut ignored), global);
        assert_eq!(ignored, Ignored::default());
        // 未知の項目、型違い、範囲外は、その項目だけが対象
        let mut stored = full;
        stored["future_option"] = json!(true);
        stored["threads"] = json!("many");
        stored["input_gain_db"] = json!(99);
        stored["sola_sec"] = json!(0.015);
        let got = lenient(&stored, "global", valid, &mut ignored);
        assert_eq!(
            got,
            GlobalSettings {
                gpu_device: Some(1),
                noise_gate: true,
                ..Default::default()
            }
        );
        assert_eq!(ignored.unknown, ["global.future_option"]);
        let mut invalid = ignored.invalid;
        invalid.sort();
        assert_eq!(
            invalid,
            ["global.input_gain_db", "global.sola_sec", "global.threads"]
        );
        // オブジェクトでなければ丸ごと既定値
        let mut ignored = Ignored::default();
        assert_eq!(
            lenient(&json!(5), "global", valid, &mut ignored),
            GlobalSettings::default()
        );
        assert_eq!(ignored.invalid, ["global"]);
    }

    #[test]
    fn patches_are_split_and_checked() {
        let (m, g) = split_patch(&json!({"pitch_shift": 2, "threads": 2, "model": {"protect": 0.3}, "global": {"sola_sec": 0}})).unwrap();
        assert_eq!((m.len(), g.len()), (2, 2));
        assert!(split_patch(&json!({"nope": 1})).is_err());
        assert!(split_patch(&json!({"model": {"threads": 2}})).is_err()); // 属する側が違う
        assert!(split_patch(&json!([1])).is_err());
        let (next, changed) = patched(&ModelSettings::default(), &m).unwrap();
        assert_eq!(
            (next.pitch_shift, next.protect, changed),
            (
                2.0,
                0.3,
                vec!["pitch_shift".to_string(), "protect".to_string()]
            )
        );
        // 同じ値は「変わった」に入らない。型違いはエラー
        assert!(
            patched(
                &ModelSettings::default(),
                json!({"chunk_sec": 0.08}).as_object().unwrap()
            )
            .unwrap()
            .1
            .is_empty()
        );
        assert!(
            patched(
                &ModelSettings::default(),
                json!({"speaker_id": "x"}).as_object().unwrap()
            )
            .is_err()
        );
        assert!(next.validate(Some(109)).is_ok());
        assert!(
            ModelSettings {
                speaker_id: 109,
                ..Default::default()
            }
            .validate(Some(109))
            .is_err()
        );
        assert!(
            ModelSettings {
                chunk_cs: 0,
                ..Default::default()
            }
            .validate(None)
            .is_err()
        );
        assert!(
            GlobalSettings {
                max_backlog_cs: 4,
                ..Default::default()
            }
            .validate()
            .is_err()
        );
    }

    #[test]
    fn quality_options_are_off_immediate_and_range_checked() {
        let m = ModelSettings::default();
        assert_eq!(m.quality(), rvcn::Quality::default());
        for key in [
            "coherent_chunks",
            "steady_sola",
            "unvoiced_f0",
            "adaptive_index",
        ] {
            assert_eq!(ModelSettings::effect(key, true), Effect::Immediate);
        }
        // 項目が無い古い設定は「無効」として読む
        let old: ModelSettings = serde_json::from_str(r#"{"pitch_shift":2.0}"#).unwrap();
        assert_eq!(old.quality(), rvcn::Quality::default());
        for (value, valid) in [(0.0, true), (1.0, true), (-0.1, false), (1.1, false)] {
            let m = ModelSettings {
                adaptive_index: value,
                ..ModelSettings::default()
            };
            assert_eq!(m.validate(None).is_ok(), valid, "{value}");
        }
    }

    #[test]
    fn loudness_follow_is_off_immediate_and_range_checked() {
        let g = GlobalSettings::default();
        assert_eq!(g.loudness_follow, 0.0);
        assert_eq!(GlobalSettings::effect("loudness_follow"), Effect::Immediate);
        // この項目が無い、以前の版の設定ファイル
        let mut old = serde_json::to_value(&g).unwrap();
        old.as_object_mut().unwrap().remove("loudness_follow");
        assert_eq!(serde_json::from_value::<GlobalSettings>(old).unwrap(), g);
        for (value, ok) in [(0.0, true), (1.0, true), (-0.1, false), (1.1, false)] {
            let next = GlobalSettings {
                loudness_follow: value,
                ..Default::default()
            };
            assert_eq!(next.validate().is_ok(), ok, "{value}");
        }
    }

    #[test]
    fn noise_gate_is_immediate_and_range_checked() {
        let g = GlobalSettings::default();
        assert_eq!((g.noise_gate, g.noise_gate_db), (false, -50.0));
        // スライダーを動かすたびにエンジンを作り直さない
        for key in ["noise_gate", "noise_gate_db"] {
            assert_eq!(GlobalSettings::effect(key), Effect::Immediate, "{key}");
        }
        let (next, changed) = patched(
            &g,
            json!({"noise_gate": true, "noise_gate_db": -42.5})
                .as_object()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(changed, vec!["noise_gate", "noise_gate_db"]);
        assert!(next.validate().is_ok());
        for bad in [0.5, -100.5] {
            assert!(
                GlobalSettings {
                    noise_gate_db: bad,
                    ..Default::default()
                }
                .validate()
                .is_err(),
                "{bad}"
            );
        }
    }
}
