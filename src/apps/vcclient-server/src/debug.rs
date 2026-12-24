//! Opt-in, loopback-only telemetry. The socket owns its capture and never receives audio.
use super::{Api, ApiError, App};
use axum::{
    Json,
    extract::{
        ConnectInfo, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use server_core::debug::{DebugChannel, DebugContext, DebugPitchProbe};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::Semaphore,
    time::{Instant, MissedTickBehavior},
};

const SCHEMA_VERSION: u32 = 1;
const SAMPLE_INTERVAL: Duration = Duration::from_millis(200);
const SESSION_LIMIT: Duration = Duration::from_secs(15 * 60);
const SEND_TIMEOUT: Duration = Duration::from_secs(2);

pub(super) struct Sessions {
    pub(super) slot: Arc<Semaphore>,
    pub(super) live_index: std::sync::Mutex<Option<Arc<server_core::service::LiveIndex>>>,
    next_id: AtomicU64,
}

impl Sessions {
    pub(super) fn new() -> Self {
        Self {
            slot: Arc::new(Semaphore::new(1)),
            live_index: std::sync::Mutex::new(None),
            next_id: AtomicU64::new(1),
        }
    }
}

pub(super) fn local_only(app: &App, peer: SocketAddr) -> Result<(), ApiError> {
    if app.addr.ip().is_loopback() && peer.ip().is_loopback() {
        Ok(())
    } else {
        Err(ApiError(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Debug Studio requires a loopback listener and client".into(),
        ))
    }
}

pub(super) async fn capabilities(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
) -> Api {
    local_only(&app, peer)?;
    Ok(Json(json!({
        "schema_version": SCHEMA_VERSION,
        "channels": [DebugChannel::Performance, DebugChannel::Buffers, DebugChannel::Pitch],
        "sample_interval_ms": SAMPLE_INTERVAL.as_millis(),
        "session_limit_ms": SESSION_LIMIT.as_millis(),
        "replay": true,
        "replay_f0": true,
        "index_explorer": true,
        "replay_features": true,
        "replay_formant": true,
        "replay_processed_wave": true,
        "replay_window": true,
        "replay_quality": true,
        "live_waves": true,
        "live_workspace": { "version": 1, "modules": ["pitch", "f0", "index", "performance", "logs", "spectrogram", "buffers", "waveform"] },
        "replay_layers": { "cpu": (0..=16).collect::<Vec<_>>(), "directml": [12] },
    })))
}

#[derive(Deserialize)]
pub(super) struct CaptureQuery {
    channel: DebugChannel,
}

pub(super) async fn capture(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(query): Query<CaptureQuery>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    local_only(&app, peer)?;
    let permit = app.debug.slot.clone().try_acquire_owned().map_err(|_| {
        ApiError(
            StatusCode::CONFLICT,
            "conflict",
            "a debug capture is already open".into(),
        )
    })?;
    let context = app.server_core.debug_context().ok_or_else(|| {
        ApiError(
            StatusCode::CONFLICT,
            "conflict",
            "start conversion before capturing".into(),
        )
    })?;
    let pitch = if query.channel == DebugChannel::Pitch {
        if !context.pitch_supported() {
            return Err(ApiError(
                StatusCode::UNPROCESSABLE_ENTITY,
                "unsupported",
                "F0 capture requires active CPU or DirectML conversion with an F0 model".into(),
            ));
        }
        Some(app.server_core.debug_pitch_probe().ok_or_else(|| {
            ApiError(
                StatusCode::CONFLICT,
                "conflict",
                "an F0 capture is already open".into(),
            )
        })?)
    } else {
        None
    };
    let id = app.debug.next_id.fetch_add(1, Ordering::Relaxed);
    Ok(upgrade
        .max_message_size(1024)
        .max_frame_size(1024)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            run(socket, app, context, query.channel, id, pitch).await;
        })
        .into_response())
}

async fn send(socket: &mut WebSocket, value: Value) -> bool {
    tokio::time::timeout(SEND_TIMEOUT, socket.send(Message::Text(value.to_string())))
        .await
        .is_ok_and(|result| result.is_ok())
}

async fn run(
    mut socket: WebSocket,
    app: App,
    context: DebugContext,
    channel: DebugChannel,
    id: u64,
    pitch: Option<DebugPitchProbe>,
) {
    let _timing_probe = matches!(channel, DebugChannel::Performance)
        .then(|| app.server_core.debug_performance_probe());
    let start = Instant::now();
    let started = json!({
        "type": "started",
        "schema_version": SCHEMA_VERSION,
        "session_id": id,
        "channel": channel,
        "context": context,
    });
    if !send(&mut socket, started).await {
        return;
    }

    let mut interval = tokio::time::interval(SAMPLE_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let timeout = tokio::time::sleep_until(start + SESSION_LIMIT);
    tokio::pin!(timeout);
    let mut last_block = None;
    let reason = loop {
        tokio::select! {
            _ = &mut timeout => break "session_limit",
            _ = interval.tick() => {
                let Some(sample) = app.server_core.debug_snapshot(&context, channel, pitch.as_ref()) else {
                    break "stream_changed";
                };
                if let Some(probe) = &pitch {
                    probe.request();
                    if last_block.is_some_and(|previous| sample.block_id <= previous) {
                        continue;
                    }
                }
                let skipped = last_block.filter(|&prev| prev != 0)
                    .map_or(0, |prev| sample.block_id.saturating_sub(prev).saturating_sub(1));
                last_block = Some(sample.block_id);
                if !send(&mut socket, json!({
                    "type": "sample",
                    "session_id": id,
                    "elapsed_ms": start.elapsed().as_millis(),
                    "unsampled_blocks": skipped,
                    "snapshot": sample,
                })).await {
                    return;
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return,
            }
        }
    };
    send(
        &mut socket,
        json!({"type": "stopped", "session_id": id, "reason": reason}),
    )
    .await;
}
