//! Explicit live PCM capture. The loopback socket owns the buffers and never writes them to disk.
use super::{ApiError, App, debug::local_only, replay::output_wav};
use axum::{
    extract::{
        ConnectInfo, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use server_core::debug::{DebugContext, DebugWaveState, MAX_DEBUG_WAVE_SECONDS};
use std::{net::SocketAddr, time::Duration};
use tokio::time::{MissedTickBehavior, timeout};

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
    let context = app.server_core.debug_context().ok_or_else(|| {
        ApiError(
            StatusCode::CONFLICT,
            "conflict",
            "start conversion before recording".into(),
        )
    })?;
    Ok(upgrade
        .max_message_size(64)
        .max_frame_size(64)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            run(socket, app, context).await;
        })
        .into_response())
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    timeout(Duration::from_secs(3), socket.send(message))
        .await
        .is_ok_and(|result| result.is_ok())
}

async fn send_json(socket: &mut WebSocket, value: Value) -> bool {
    send(socket, Message::Text(value.to_string())).await
}

async fn run(mut socket: WebSocket, app: App, context: DebugContext) {
    let Some(probe) = app.server_core.debug_wave_probe(&context) else {
        send_json(
            &mut socket,
            json!({ "type": "error", "code": "unsupported" }),
        )
        .await;
        return;
    };
    if !send_json(
        &mut socket,
        json!({ "type": "started", "schema_version": 1, "limit_ms": MAX_DEBUG_WAVE_SECONDS * 1000 }),
    )
    .await
    {
        return;
    }
    let mut interval = tokio::time::interval(Duration::from_millis(200));
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let deadline = tokio::time::sleep(Duration::from_secs(MAX_DEBUG_WAVE_SECONDS as u64 + 3));
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            _ = &mut deadline => break,
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) if text == "stop" => break,
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return,
            },
            _ = interval.tick() => {
                if !app.server_core.debug_wave_stream_is_current(&context) {
                    break;
                }
                match probe.progress() {
                    DebugWaveState::Recording { elapsed_ms } => {
                        if !send_json(&mut socket, json!({ "type": "progress", "elapsed_ms": elapsed_ms })).await {
                            return;
                        }
                    }
                    DebugWaveState::Complete | DebugWaveState::Interrupted => break,
                }
            }
        }
    }

    if !app.server_core.debug_wave_stream_is_current(&context)
        || matches!(probe.progress(), DebugWaveState::Interrupted)
    {
        send_json(
            &mut socket,
            json!({ "type": "error", "code": "stream_changed" }),
        )
        .await;
        return;
    }
    let Some((input, output)) = probe.take() else {
        send_json(&mut socket, json!({ "type": "error", "code": "empty" })).await;
        return;
    };
    let input_rate = context.engine.in_sample_rate;
    let output_rate = context.engine.out_sample_rate;
    let elapsed_ms = input.len() * 1000 / input_rate as usize;
    let Ok((input, output)) = tokio::task::spawn_blocking(move || {
        (
            output_wav(input_rate, &input),
            output_wav(output_rate, &output),
        )
    })
    .await
    else {
        send_json(&mut socket, json!({ "type": "error", "code": "internal" })).await;
        return;
    };
    if send_json(
        &mut socket,
        json!({
            "type": "result",
            "schema_version": 1,
            "elapsed_ms": elapsed_ms,
            "input_bytes": input.len(),
            "output_bytes": output.len(),
        }),
    )
    .await
        && send(&mut socket, Message::Binary(input)).await
    {
        send(&mut socket, Message::Binary(output)).await;
    }
}
