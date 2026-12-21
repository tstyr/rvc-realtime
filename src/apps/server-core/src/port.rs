//! ストリームポート: ネットワークなど「デバイス以外」の音声経路を server-core につなぐ口 (ネットワークの実装は持たない)。
//! 同時に接続できるクライアントは 1 つだけ。入力は任意の大きさの塊で `push` し、変換スレッドがブロック単位で取り出す。
//! 出力は接続時に渡したコールバックへ、連番と「どこまでの入力から作ったか」を付けて渡す。
use crate::error::{ServerCoreError, ServerCoreResult};
use std::{
    collections::VecDeque,
    sync::{Condvar, Mutex},
    time::Duration,
};

/// 出力 1 ブロック。
#[derive(Clone, Debug)]
pub struct OutBlock {
    /// 接続ごとに 0 から数える連番。
    pub seq: u32,
    /// このブロックを作るのに使った入力の終端 (接続後に受け取った入力サンプルの通し番号、入力レート)。
    /// クライアントは「その番号のサンプルを送った時刻」と受信時刻の差で往復遅延を測れる。
    pub input_end: u64,
    /// 接続後に滞留超過で捨てた入力サンプルの累計 (入力レート)。
    pub dropped: u64,
    /// 出力レートのモノラル PCM。
    pub samples: Vec<f32>,
}

/// 出力の受け取り側。false を返すと接続を切る (受け手がいなくなったとき)。
pub type OutSink = Box<dyn FnMut(OutBlock) -> bool + Send>;

struct Session {
    id: u64,
    in_rate: u32,
    out_rate: u32,
    queue: VecDeque<f32>,
    /// 受け取った入力サンプルの累計。
    received: u64,
    dropped: u64,
    seq: u32,
    sink: OutSink,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct PortStatus {
    pub session: u64,
    pub in_sample_rate: u32,
    pub out_sample_rate: u32,
    pub queued_ms: f64,
    pub dropped_ms: f64,
    pub blocks_sent: u32,
}

pub struct StreamPort {
    inner: Mutex<PortState>,
    arrived: Condvar,
}

struct PortState {
    session: Option<Session>,
    last_id: u64,
    input_enabled: bool,
}

impl Default for StreamPort {
    fn default() -> Self {
        Self {
            inner: Mutex::new(PortState {
                session: None,
                last_id: 0,
                input_enabled: true,
            }),
            arrived: Condvar::new(),
        }
    }
}

pub(crate) enum Take {
    /// ブロックを取り出した (input_end, dropped 累計)。
    Ready(u64, u64),
    /// まだ足りない (接続なしを含む)。
    Wait,
}

pub fn valid_rate(rate: u32) -> bool {
    (8000..=192_000).contains(&rate) && rate % 100 == 0
}

impl StreamPort {
    pub fn new() -> StreamPort {
        StreamPort::default()
    }

    /// 接続する。既に接続があれば conflict。レートは 8000〜192000 Hz で 100 の倍数。
    pub fn attach(&self, in_rate: u32, out_rate: u32, sink: OutSink) -> ServerCoreResult<u64> {
        if !valid_rate(in_rate) || !valid_rate(out_rate) {
            return Err(ServerCoreError::invalid(
                "sample rates must be multiples of 100 within 8000..192000 Hz",
            ));
        }
        let mut g = self.inner.lock().unwrap();
        if g.session.is_some() {
            return Err(ServerCoreError::new(
                "conflict",
                "an audio stream client is already connected (only one is allowed)",
            ));
        }
        g.last_id += 1;
        let id = g.last_id;
        g.session = Some(Session {
            id,
            in_rate,
            out_rate,
            queue: VecDeque::new(),
            received: 0,
            dropped: 0,
            seq: 0,
            sink,
        });
        self.arrived.notify_all();
        Ok(id)
    }

    pub fn detach(&self, id: u64) {
        let mut g = self.inner.lock().unwrap();
        if g.session.as_ref().is_some_and(|s| s.id == id) {
            g.session = None;
        }
    }

    /// 有効な経路の入力を積む。音声の通し番号は停止中の入力も含める。
    /// 接続が既に無ければ false。
    pub fn push(&self, id: u64, samples: &[f32]) -> bool {
        let mut g = self.inner.lock().unwrap();
        let enabled = g.input_enabled;
        match g.session.as_mut() {
            Some(s) if s.id == id => {
                s.received += samples.len() as u64;
                if enabled {
                    s.queue.extend(samples.iter().copied());
                    self.arrived.notify_all();
                }
                true
            }
            _ => false,
        }
    }

    pub fn status(&self) -> Option<PortStatus> {
        let g = self.inner.lock().unwrap();
        g.session.as_ref().map(|s| PortStatus {
            session: s.id,
            in_sample_rate: s.in_rate,
            out_sample_rate: s.out_rate,
            queued_ms: s.queue.len() as f64 * 1000.0 / s.in_rate as f64,
            dropped_ms: s.dropped as f64 * 1000.0 / s.in_rate as f64,
            blocks_sent: s.seq,
        })
    }

    /// (接続 id, 入力レート, 出力レート)
    pub(crate) fn session(&self) -> Option<(u64, u32, u32)> {
        self.inner
            .lock()
            .unwrap()
            .session
            .as_ref()
            .map(|s| (s.id, s.in_rate, s.out_rate))
    }

    /// 停止中や別経路の入力を保持しない。次に受け付けるときは空の状態から開始する。
    pub(crate) fn set_input_enabled(&self, enabled: bool) {
        let mut g = self.inner.lock().unwrap();
        g.input_enabled = enabled;
        if !enabled && let Some(s) = g.session.as_mut() {
            s.queue.clear();
        }
    }

    /// `n` サンプル取り出す。滞留が `n + max_backlog` を超えていたら、古い方を捨てて最新の `n` だけ残す。
    /// 足りなければ `timeout` まで待つ。
    pub(crate) fn take(
        &self,
        id: u64,
        n: usize,
        max_backlog: usize,
        out: &mut Vec<f32>,
        timeout: Duration,
    ) -> Take {
        let mut g = self.inner.lock().unwrap();
        let ready = |g: &PortState| {
            g.session
                .as_ref()
                .is_some_and(|s| s.id == id && s.queue.len() >= n)
        };
        if !ready(&g) {
            g = self.arrived.wait_timeout(g, timeout).unwrap().0;
            if !ready(&g) {
                return Take::Wait;
            }
        }
        let s = g.session.as_mut().unwrap();
        if s.queue.len() > n + max_backlog {
            let drop = s.queue.len() - n;
            s.queue.drain(..drop);
            s.dropped += drop as u64;
        }
        out.clear();
        out.extend(s.queue.drain(..n));
        Take::Ready(s.received - s.queue.len() as u64, s.dropped)
    }

    /// 出力を渡す。接続が変わっていれば捨てる。
    pub(crate) fn emit(&self, id: u64, samples: Vec<f32>, input_end: u64, dropped: u64) {
        let mut g = self.inner.lock().unwrap();
        let Some(s) = g.session.as_mut().filter(|s| s.id == id) else {
            return;
        };
        let block = OutBlock {
            seq: s.seq,
            input_end,
            dropped,
            samples,
        };
        s.seq = s.seq.wrapping_add(1);
        if !(s.sink)(block) {
            g.session = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paused_input_is_discarded_and_resume_keeps_sample_positions() {
        let port = StreamPort::new();
        let id = port.attach(48_000, 48_000, Box::new(|_| true)).unwrap();
        assert!(port.push(id, &[0.25; 4]));
        port.set_input_enabled(false);
        assert!(port.push(id, &[0.5; 8]));

        let status = port.status().unwrap();
        assert_eq!(status.queued_ms, 0.0);
        assert_eq!(status.dropped_ms, 0.0);
        let mut out = Vec::new();
        assert!(matches!(
            port.take(id, 4, 8, &mut out, Duration::ZERO),
            Take::Wait
        ));

        port.set_input_enabled(true);
        assert!(port.push(id, &[0.75; 4]));
        assert!(matches!(
            port.take(id, 4, 8, &mut out, Duration::ZERO),
            Take::Ready(16, 0)
        ));
        assert_eq!(out, [0.75; 4]);
    }
}
