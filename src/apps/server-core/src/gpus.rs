//! GPU の一覧と、それを使う 2 つの判断: 初回に選ぶバックエンド ([`first_run_backend`]) と、GPU が失敗したときの続け方
//! ([`Recovery`])。どちらも入力だけで決まる関数にして、GPU の無い計算機でも試せるようにしている。
//! 決めた理由は docs/adr/automatic-gpu-and-fallback.md。
use serde::Serialize;
use std::time::{Duration, Instant};

/// 初回に DirectML を選ぶのに要る専用ビデオメモリ。初期化で約 1.6 GiB を使う (docs/adr/directml-initialization-memory.md)。
/// 2 GB の GPU は 2048 MiB より少し小さく報告されるので、それが入る値にしてある。
pub const FIRST_RUN_MIN_DEDICATED_MIB: u64 = 1900;

/// 使える GPU (`GET /info` の `gpus.adapters`)。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Gpu {
    /// 設定 `gpu_device` に入れる番号。
    pub device: u32,
    /// 同じ GPU がリモートデスクトップなどのためにもう一度並んでいるときの、その番号。
    pub also_listed_as: Vec<u32>,
    pub name: String,
    /// "nvidia" / "amd" / "intel" / "other"
    pub vendor: &'static str,
    pub dedicated_mib: u64,
    pub usable: bool,
    /// 使えない理由 (使えるなら null)。
    pub reason: Option<String>,
    /// `gpu_device` が null のときに使われる GPU か。
    pub automatic: bool,
}

/// GPU の一覧。調べ終わるまで `ready` は false。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct GpuList {
    pub ready: bool,
    /// 一覧を作れなかった理由。
    pub error: Option<String>,
    pub adapters: Vec<Gpu>,
}

impl GpuList {
    pub(crate) fn from_probe(found: rvcn::Result<Vec<rvcn::GpuInfo>>) -> GpuList {
        let (found, error) = match found {
            Ok(found) => (found, None),
            Err(e) => (Vec::new(), Some(e.message().to_string())),
        };
        let mut adapters: Vec<Gpu> = Vec::new();
        for g in found.iter().filter(|g| g.duplicate_of.is_none()) {
            let same: Vec<_> = found
                .iter()
                .filter(|o| o.duplicate_of == Some(g.device))
                .collect();
            adapters.push(Gpu {
                device: g.device,
                also_listed_as: same.iter().map(|o| o.device).collect(),
                name: g.name.clone(),
                vendor: match g.vendor_id {
                    0x10de => "nvidia",
                    0x1002 | 0x1022 => "amd",
                    0x8086 => "intel",
                    _ => "other",
                },
                dedicated_mib: g.dedicated_bytes >> 20,
                usable: g.unusable.is_none(),
                reason: g.unusable.clone(),
                automatic: g.automatic || same.iter().any(|o| o.automatic),
            });
        }
        GpuList {
            ready: true,
            error,
            adapters,
        }
    }

    /// 調べ終わって、使える GPU が 1 つも無いときの理由。
    pub(crate) fn none_usable(&self) -> Option<String> {
        if !self.ready || self.adapters.iter().any(|g| g.usable) {
            return None;
        }
        self.adapters
            .iter()
            .find_map(|g| g.reason.clone())
            .or_else(|| self.error.clone())
            .or_else(|| Some("no GPU was found".into()))
    }
}

/// まだ設定が保存されていないときに使うバックエンド。自動で選ばれる GPU が使えて、メモリも足りるなら DirectML、
/// そうでなければ `otherwise` (設定の初期値)。
pub fn first_run_backend(gpus: &[Gpu], otherwise: &str) -> String {
    let enough =
        |g: &Gpu| g.automatic && g.usable && g.dedicated_mib >= FIRST_RUN_MIN_DEDICATED_MIB;
    if gpus.iter().any(enough) {
        "directml".into()
    } else {
        otherwise.into()
    }
}

/// GPU で作り直したあと、この時間のうちにまた失敗したら、GPU をあきらめる。
const STABLE_AFTER: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Next {
    RetryGpu,
    UseCpu,
}

/// GPU のエンジンが失敗したときの続け方。1 回は GPU で作り直し、それも失敗するか、すぐにまた失敗したら CPU に替える。
/// 開始し直したときと、GPU のエンジンを作り直す設定の変更があったときは、新しく作って最初からやり直す。
#[derive(Clone, Copy, Debug, Default)]
pub(crate) enum Recovery {
    #[default]
    Gpu,
    Retrying,
    Recovered(Instant),
    Cpu,
}

impl Recovery {
    /// GPU のエンジンの構築か変換が失敗した。`retry`: 作り直せば直ることがある失敗か。
    pub(crate) fn failed(&mut self, now: Instant, retry: bool) -> Next {
        let again = match *self {
            Recovery::Gpu => retry,
            Recovery::Recovered(at) => retry && now.duration_since(at) >= STABLE_AFTER,
            Recovery::Retrying | Recovery::Cpu => false,
        };
        *self = if again {
            Recovery::Retrying
        } else {
            Recovery::Cpu
        };
        if again { Next::RetryGpu } else { Next::UseCpu }
    }

    /// エンジンができた。
    pub(crate) fn built(&mut self, now: Instant) {
        if matches!(self, Recovery::Retrying) {
            *self = Recovery::Recovered(now);
        }
    }

    pub(crate) fn on_cpu(&self) -> bool {
        matches!(self, Recovery::Cpu)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(device: u32, dedicated_mib: u64) -> rvcn::GpuInfo {
        rvcn::GpuInfo {
            device,
            duplicate_of: None,
            name: format!("GPU {device}"),
            vendor_id: 0x10de,
            dedicated_bytes: dedicated_mib << 20,
            unusable: None,
            automatic: false,
        }
    }

    fn choice(found: Vec<rvcn::GpuInfo>) -> String {
        first_run_backend(&GpuList::from_probe(Ok(found)).adapters, "cpu")
    }

    #[test]
    fn first_run_uses_the_automatic_gpu_only_when_it_is_usable_and_large_enough() {
        let auto = |g: rvcn::GpuInfo| rvcn::GpuInfo {
            automatic: true,
            ..g
        };
        assert_eq!(choice(vec![]), "cpu");
        assert_eq!(choice(vec![auto(info(0, 8067))]), "directml");
        assert_eq!(choice(vec![auto(info(0, 1900))]), "directml");
        assert_eq!(choice(vec![auto(info(0, 1899))]), "cpu");
        // 大きな GPU があっても、自動で選ばれるのが別の GPU なら使わない (`gpu_device` は決めないため)
        assert_eq!(choice(vec![auto(info(0, 512)), info(1, 8192)]), "cpu");
        let mut broken = auto(info(0, 8067));
        broken.unusable = Some("feature level".into());
        assert_eq!(choice(vec![broken]), "cpu");
        // AMD も同じ条件
        let mut amd = auto(info(0, 8176));
        amd.vendor_id = 0x1002;
        assert_eq!(choice(vec![amd]), "directml");
        assert_eq!(first_run_backend(&[], "metal"), "metal");
    }

    #[test]
    fn the_same_gpu_is_shown_once_and_keeps_both_numbers() {
        let twin = rvcn::GpuInfo {
            duplicate_of: Some(0),
            automatic: true,
            ..info(1, 8067)
        };
        let list = GpuList::from_probe(Ok(vec![info(0, 8067), twin, info(2, 4096)]));
        assert!(list.ready && list.error.is_none());
        let shown: Vec<_> = list
            .adapters
            .iter()
            .map(|g| (g.device, g.also_listed_as.clone(), g.automatic))
            .collect();
        assert_eq!(shown, [(0, vec![1], true), (2, vec![], false)]);
        assert_eq!(list.adapters[0].vendor, "nvidia");
        assert_eq!(list.none_usable(), None);
    }

    #[test]
    fn a_reason_is_given_when_no_gpu_can_be_used() {
        assert_eq!(GpuList::default().none_usable(), None, "まだ調べていない");
        assert!(GpuList::from_probe(Ok(vec![])).none_usable().is_some());
        let mut old = info(0, 8067);
        old.unusable = Some("too old".into());
        let list = GpuList::from_probe(Ok(vec![old]));
        assert_eq!(list.none_usable().as_deref(), Some("too old"));
        let list = GpuList::from_probe(Err(rvcn::Error::Gpu("dxgi".into())));
        assert_eq!(list.none_usable().as_deref(), Some("dxgi"));
    }

    #[test]
    fn a_gpu_failure_is_retried_once_and_then_moves_to_the_cpu() {
        let t = Instant::now();
        let after = |s| t + Duration::from_secs(s);
        // 失われて、作り直せた。60 秒以上あとの喪失は、また GPU で作り直す
        let mut r = Recovery::default();
        assert_eq!(r.failed(t, true), Next::RetryGpu);
        r.built(after(3));
        assert!(!r.on_cpu());
        assert_eq!(r.failed(after(63), true), Next::RetryGpu);
        r.built(after(65));
        // すぐにまた失われた
        assert_eq!(r.failed(after(124), true), Next::UseCpu);
        r.built(after(126));
        assert!(r.on_cpu(), "CPU のエンジンができても、GPU には戻らない");
        // 作り直しも失敗した
        let mut r = Recovery::default();
        assert_eq!(r.failed(t, true), Next::RetryGpu);
        assert_eq!(r.failed(after(1), true), Next::UseCpu);
        // 作り直しても直らない失敗 (実行時ライブラリが無い) は、すぐ CPU に替える
        assert_eq!(Recovery::default().failed(t, false), Next::UseCpu);
    }
}
