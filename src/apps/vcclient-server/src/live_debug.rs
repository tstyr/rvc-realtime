//! A single loopback subscription for the live workspace. Every sample is replaceable.
use super::{ApiError, App, debug::local_only, same_token};
use axum::{
    extract::{
        ConnectInfo, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use server_core::{
    debug::{DebugChannel, DebugContext, DiagnosticSample, LIVE_FEATURE, LIVE_SPECTRUM, LIVE_WAVE},
    logging::{self, Level},
    service::LiveIndex,
};
use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    task::JoinHandle,
    time::{self, Instant, MissedTickBehavior},
};

const PROTOCOL: &str = "rvc-live-v1";
const MAX_LOGS: usize = 32;

pub(super) fn socket_token(header: &str, expected: &str) -> bool {
    if header.len() > 8192 {
        return false;
    }
    let Some(encoded) = header
        .split(',')
        .map(str::trim)
        .find_map(|v| v.strip_prefix("auth."))
    else {
        return false;
    };
    if encoded.len() != expected.len() * 2 {
        return false;
    }
    let value = (0..encoded.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(encoded.get(i..i + 2)?, 16).ok())
        .collect::<Option<Vec<_>>>();
    value
        .and_then(|v| String::from_utf8(v).ok())
        .is_some_and(|value| same_token(&value, expected))
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Feed {
    Pitch,
    Performance,
    Buffers,
    Index,
    Waveform,
    Spectrogram,
    Logs,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Control {
    Subscribe { version: u8, channels: Vec<Feed> },
    PrepareIndex { version: u8 },
}

struct Cancel(Arc<AtomicBool>);
impl Cancel {
    fn stop(&self) {
        self.0.store(true, Ordering::Release);
    }
}
impl Drop for Cancel {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Preparation {
    cancel: Cancel,
    task: JoinHandle<Result<LiveIndex, server_core::ServerCoreError>>,
}

pub(super) async fn upgrade(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    local_only(&app, peer)?;
    let permit = app.debug.slot.clone().try_acquire_owned().map_err(|_| {
        ApiError(
            StatusCode::CONFLICT,
            "conflict",
            "another debug session is active".into(),
        )
    })?;
    Ok(upgrade
        .protocols([PROTOCOL])
        .max_message_size(1024)
        .max_frame_size(1024)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            run(socket, app).await;
        })
        .into_response())
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    time::timeout(Duration::from_secs(1), socket.send(message))
        .await
        .is_ok_and(|r| r.is_ok())
}

async fn send_json(socket: &mut WebSocket, value: Value) -> bool {
    send(socket, Message::Text(value.to_string())).await
}

/// PCM keeps its original sampling rate. The browser worker performs the FFT.
fn spectrum_frame(epoch: u64, elapsed_ms: u64, sample: &DiagnosticSample) -> Vec<u8> {
    let input = sample.input.pcm();
    let output = sample.output.pcm();
    let mut bytes = Vec::with_capacity(44 + 2 * (input.len() + output.len()));
    bytes.extend_from_slice(b"RVS1");
    bytes.extend_from_slice(&epoch.to_le_bytes());
    bytes.extend_from_slice(&sample.block.to_le_bytes());
    bytes.extend_from_slice(&elapsed_ms.to_le_bytes());
    for (rate, count) in [
        (sample.input.rate, input.len()),
        (sample.output.rate, output.len()),
    ] {
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(count as u32).to_le_bytes());
    }
    for &v in input.iter().chain(output) {
        bytes.extend_from_slice(&((v * 32767.0).round() as i16).to_le_bytes());
    }
    bytes
}

fn safe_log_text(text: &str) -> String {
    let body = (0..3)
        .try_fold(text, |rest, _| {
            rest.trim_start().split_once(' ').map(|(_, tail)| tail)
        })
        .unwrap_or(text);
    let prefix = text[..text.len() - body.len()].trim_end();
    if body.contains(['/', '\\']) || body.contains("token=") || body.contains("Bearer ") {
        return format!("{prefix} [details hidden]");
    }
    text.chars().take(640).collect()
}

async fn run(mut socket: WebSocket, app: App) {
    let core = &app.server_core;
    let mut pending_index: Option<Preparation> = None;
    let Some(audio) = core.debug_live_probe() else {
        return;
    };
    let mut performance = None;
    let mut pitch = None;
    let mut feeds = HashSet::new();
    let mut interval = time::interval(Duration::from_millis(100));
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let started = Instant::now();
    let mut context: Option<DebugContext> = None;
    let mut epoch = 0u64;
    let mut last_pitch = 0;
    let mut last_metrics = 0;
    let mut log_after = 0;
    let mut tick = 0u64;
    let mut index_sent = None;
    let mut idle_since = Instant::now();
    if !send_json(&mut socket, json!({"type":"hello","version":1})).await {
        return;
    }
    loop {
        tokio::select! {
            msg = socket.recv() => match msg {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<Control>(&text) {
                    Ok(Control::Subscribe { version: 1, channels }) if channels.len() <= 7 => {
                        let new = channels.into_iter().collect::<HashSet<_>>();
                        if !new.contains(&Feed::Index) && let Some(pending) = &pending_index { pending.cancel.stop(); }
                        if !new.contains(&Feed::Index) || !feeds.contains(&Feed::Index) { index_sent = None; }
                        if new.contains(&Feed::Pitch) && !feeds.contains(&Feed::Pitch) { last_pitch = 0; }
                        last_metrics = 0;
                        audio.request(0);
                        feeds = new;
                        if feeds.is_empty() { idle_since = Instant::now(); }
                        performance = if feeds.contains(&Feed::Performance) {
                            performance.or_else(|| Some(core.debug_performance_probe()))
                        } else { None };
                        if !feeds.contains(&Feed::Pitch) { pitch = None; }
                    }
                    Ok(Control::PrepareIndex { version: 1 }) if feeds.contains(&Feed::Index) => {
                        if pending_index.is_some() {
                            if !send_json(&mut socket, json!({"type":"index_error","version":1,"code":"busy"})).await { break; }
                            continue;
                        }
                        let core = core.clone();
                        let stopped = Arc::new(AtomicBool::new(false));
                        let cancel = Cancel(stopped.clone());
                        let task = tokio::task::spawn_blocking(move || core.prepare_live_index(|| stopped.load(Ordering::Acquire)));
                        pending_index = Some(Preparation { cancel, task });
                        if !send_json(&mut socket, json!({"type":"index_preparing","version":1})).await { break; }
                    }
                    _ => break,
                },
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            },
            _ = interval.tick() => {
                if feeds.is_empty() {
                    if idle_since.elapsed() >= Duration::from_secs(8) { break; }
                    continue;
                }
                tick = tick.wrapping_add(1);
                let elapsed = started.elapsed().as_millis() as u64;
                if pending_index.as_ref().is_some_and(|item| item.task.is_finished()) {
                    let pending = pending_index.take().unwrap();
                    let cancelled = pending.cancel.0.load(Ordering::Acquire);
                    let result = pending.task.await;
                    if cancelled { continue; }
                    match result {
                        Ok(Ok(index)) => {
                            *app.debug.live_index.lock().unwrap() = Some(Arc::new(index));
                            index_sent = None;
                        }
                        other => {
                            let code = other.ok().and_then(Result::err).map_or("internal", |e| {
                                let detail = if e.message.contains(['/', '\\']) { "[details hidden]" } else { &e.message };
                                server_core::log_warn!("live-debug", "INDEX preparation failed code={} detail={detail}", e.code);
                                e.code
                            });
                            if !send_json(&mut socket, json!({"type":"index_error","version":1,"code":code})).await { break; }
                        }
                    }
                }
                if context.as_ref().is_none_or(|c| !core.debug_wave_stream_is_current(c)) {
                    let next = core.debug_context();
                    if context.is_some() || next.is_some() || epoch == 0 {
                        epoch += 1;
                        audio.request(0);
                        last_pitch = 0;
                        last_metrics = 0;
                        pitch = None;
                        index_sent = None;
                        context = next;
                        if !send_json(&mut socket,json!({"type":"context","version":1,"epoch":epoch,"elapsed_ms":elapsed,"block":0,"context":context})).await { break; }
                    }
                }
                if feeds.contains(&Feed::Logs) && tick.is_multiple_of(10) {
                    let logs = logging::recent(MAX_LOGS, Level::Info, log_after).into_iter().map(|mut line| {
                        line.text = safe_log_text(&line.text);
                        line
                    }).collect::<Vec<_>>();
                    if let Some(last) = logs.last() {
                        log_after = last.seq;
                        if !send_json(&mut socket,json!({"type":"logs","version":1,"epoch":epoch,"block":0,"elapsed_ms":elapsed,"logs":logs})).await { break; }
                    }
                }
                let cached = if feeds.contains(&Feed::Index) {
                    let identity = if let Some(ctx) = &context {
                        ctx.settings.model_id.clone().zip(ctx.index_revision)
                    } else { core.debug_index_identity() };
                    app.debug.live_index.lock().unwrap().as_ref().filter(|r| {
                        identity.as_ref().is_some_and(|(id, revision)| id == &r.model_id && *revision == r.revision)
                    }).cloned()
                } else { None };
                if let Some(index) = &cached && index_sent.as_deref() != Some(index.sha256.as_str()) {
                    if !send_json(&mut socket,json!({"type":"index_view","version":1,"epoch":epoch,"block":0,"elapsed_ms":elapsed,"index":&**index})).await { break; }
                    index_sent = Some(index.sha256.clone());
                }
                if cached.is_none() && index_sent.take().is_some()
                    && !send_json(&mut socket,json!({"type":"index_view","version":1,"epoch":epoch,"block":0,"elapsed_ms":elapsed,"index":null})).await { break; }
                let Some(ctx) = &context else { continue };
                let pitch_enabled = feeds.contains(&Feed::Pitch) && ctx.pitch_supported();
                if pitch_enabled && pitch.is_none() { pitch = core.debug_pitch_probe(); }
                if let Some(probe) = &pitch && tick.is_multiple_of(2) {
                    if let Some(sample) = core.debug_snapshot(ctx, DebugChannel::Pitch, Some(probe)) && sample.block_id > last_pitch {
                        last_pitch = sample.block_id;
                        if !send_json(&mut socket,json!({"type":"sample","version":1,"epoch":epoch,"block":last_pitch,"elapsed_ms":elapsed,"pitch":sample})).await { break; }
                    }
                    probe.request();
                }
                if tick.is_multiple_of(2) && (feeds.contains(&Feed::Performance) || feeds.contains(&Feed::Buffers)) {
                    let perf = feeds.contains(&Feed::Performance).then(|| core.debug_snapshot(ctx, DebugChannel::Performance, None)).flatten();
                    let buffers = feeds.contains(&Feed::Buffers).then(|| core.debug_snapshot(ctx, DebugChannel::Buffers, None)).flatten();
                    let block = perf.as_ref().or(buffers.as_ref()).map_or(0, |r| r.block_id);
                    if block > last_metrics {
                        last_metrics = block;
                        if !send_json(&mut socket,json!({"type":"sample","version":1,"epoch":epoch,"block":block,"elapsed_ms":elapsed,"performance":perf,"buffers":buffers})).await { break; }
                    }
                }
                let mut mask = 0;
                if feeds.contains(&Feed::Waveform) { mask |= LIVE_WAVE; }
                if feeds.contains(&Feed::Spectrogram) { mask |= LIVE_SPECTRUM; }
                if feeds.contains(&Feed::Index) && cached.is_some() && tick.is_multiple_of(5)
                    && ctx.engine.index.is_some() && !ctx.settings.global.passthrough
                    && ctx.settings.model.as_ref().is_some_and(|model| model.index_ratio > 0.0)
                    && matches!(ctx.engine.backend.as_str(), "cpu" | "directml") { mask |= LIVE_FEATURE; }
                if let Some(sample) = audio.read(ctx, mask | if cached.is_some() { LIVE_FEATURE } else { 0 }) {
                    let reading = cached.as_ref().zip(sample.feature.as_ref()).and_then(|(idx, feat)| idx.reading(feat));
                    let wave = (mask & LIVE_WAVE != 0 && !sample.input.envelope().is_empty()).then(|| {
                        let lane = |x: &server_core::debug::DiagnosticLane| json!({"rate":x.rate,"frames":x.frames,"clips":x.clips,"peaks":x.envelope()});
                        json!({"input":lane(&sample.input),"output":lane(&sample.output)})
                    });
                    if (wave.is_some() || reading.is_some()) && !send_json(&mut socket,json!({
                        "type":"sample","version":1,"epoch":epoch,"block":sample.block,"elapsed_ms":elapsed,"wave":wave,"index":reading,
                    })).await { break; }
                    if mask & LIVE_SPECTRUM != 0 && !sample.input.pcm().is_empty()
                        && !send(&mut socket, Message::Binary(spectrum_frame(epoch, elapsed, &sample))).await { break; }
                }
                if mask != 0 { audio.request(mask); }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn socket_credentials_are_encoded_and_scoped() {
        assert!(socket_token("rvc-live-v1, auth.7465737420", "test "));
        assert!(!socket_token("rvc-live-v1, auth.7465737421", "test "));
        assert!(!socket_token("rvc-live-v1, auth.🧪", "test"));
        assert!(!socket_token("rvc-live-v1", "test"));
    }

    #[test]
    fn workspace_logs_keep_the_source_when_details_are_hidden() {
        assert_eq!(
            safe_log_text("2026-12-22T00:00:00.000Z INFO  model path=C:\\private"),
            "2026-12-22T00:00:00.000Z INFO  model [details hidden]"
        );
        assert_eq!(
            safe_log_text("2026-12-22T00:00:00.000Z WARN  engine stopped"),
            "2026-12-22T00:00:00.000Z WARN  engine stopped"
        );
    }
}
