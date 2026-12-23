//! バックエンドが使える GPU の一覧 (`rvcn_probe_gpus`)。
use crate::{Backend, Result, check, sys};
use std::ffi::{CStr, c_char};

/// [`Config::device`](crate::Config::device) に指定できる GPU。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GpuInfo {
    /// [`Config::device`](crate::Config::device) に渡す番号。
    pub device: u32,
    /// 同じ GPU が、リモートデスクトップや仮想ディスプレイのためにもう一度並んでいるとき、元の番号。
    pub duplicate_of: Option<u32>,
    pub name: String,
    /// PCI のベンダー ID (0x10de = NVIDIA、0x1002 = AMD、0x8086 = Intel)。
    pub vendor_id: u32,
    /// 専用ビデオメモリ (バイト)。主メモリを共有する GPU では小さい。
    pub dedicated_bytes: u64,
    /// None: 使える。Some: 使えない理由。
    pub unusable: Option<String>,
    /// 番号を指定しないときに選ばれる GPU か。
    pub automatic: bool,
}

/// GPU を番号順に並べる。GPU ごとにデバイスを 1 つ作って捨てるので、0.1 秒から数秒かかる (音声のスレッドで呼ばない)。
/// 対応するのは DirectML だけで、ほかのバックエンドと DirectML を含まないビルドでは [`Error::Unsupported`](crate::Error::Unsupported)。
pub fn probe_gpus(backend: Backend) -> Result<Vec<GpuInfo>> {
    let mut list = [sys::rvcn_gpu_info::EMPTY; 16];
    let mut count = 0;
    // SAFETY: 書き込み先とその要素数を渡す。
    check(unsafe {
        sys::rvcn_probe_gpus(
            backend.id(),
            list.as_mut_ptr(),
            list.len() as i32,
            &mut count,
        )
    })?;
    let text = |s: &[c_char]| {
        // SAFETY: C 側が必ず NUL 終端で書く (初期値も 0)。
        unsafe { CStr::from_ptr(s.as_ptr()) }
            .to_string_lossy()
            .into_owned()
    };
    Ok(list
        .iter()
        .take(count.max(0) as usize)
        .map(|g| GpuInfo {
            device: g.device.max(0) as u32,
            duplicate_of: u32::try_from(g.duplicate_of).ok(),
            name: text(&g.name),
            vendor_id: g.vendor_id,
            dedicated_bytes: g.dedicated_bytes,
            unusable: (g.usable == 0).then(|| text(&g.reason)),
            automatic: g.automatic != 0,
        })
        .collect())
}
