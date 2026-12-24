//! One bounded offline job per loopback WebSocket. The socket never changes the live route.
use super::{ApiError, App, debug::local_only};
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
use server_core::{MAX_REPLAY_SECONDS, ReplayOptions, ReplayProgress, ServerCoreError};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::sync::{OwnedSemaphorePermit, oneshot, watch};
use tokio::time::{MissedTickBehavior, timeout};

const MAX_INPUT_BYTES: usize = MAX_REPLAY_SECONDS * 192_000 * 4;
const RECEIVE_TIMEOUT: Duration = Duration::from_secs(12);
const SEND_TIMEOUT: Duration = Duration::from_secs(5);
const JOB_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_rate: u32,
    options: ReplayOptions,
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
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
        .max_message_size(MAX_INPUT_BYTES)
        .max_frame_size(MAX_INPUT_BYTES)
        .on_upgrade(move |socket| run(socket, app, permit))
        .into_response())
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    timeout(SEND_TIMEOUT, socket.send(message))
        .await
        .is_ok_and(|r| r.is_ok())
}

async fn json_message(socket: &mut WebSocket, value: Value) -> bool {
    send(socket, Message::Text(value.to_string())).await
}

async fn error(socket: &mut WebSocket, code: &str) {
    json_message(socket, json!({ "type": "error", "code": code })).await;
}

async fn receive(socket: &mut WebSocket) -> Option<Message> {
    timeout(RECEIVE_TIMEOUT, async {
        loop {
            match socket.recv().await? {
                Ok(Message::Ping(_) | Message::Pong(_)) => {}
                result => return result.ok(),
            }
        }
    })
    .await
    .ok()
    .flatten()
}

pub(super) fn output_wav(rate: u32, samples: &[f32]) -> Vec<u8> {
    let data_bytes = (4 * samples.len()) as u32;
    let mut wav = Vec::with_capacity(56 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(48 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt \x10\0\0\0\x03\0\x01\0");
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate * 4).to_le_bytes());
    wav.extend_from_slice(b"\x04\0\x20\0fact\x04\0\0\0");
    wav.extend_from_slice(&(samples.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for sample in samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

async fn run(mut socket: WebSocket, app: App, permit: OwnedSemaphorePermit) {
    let request = match receive(&mut socket).await {
        Some(Message::Text(text)) if text.len() <= 1024 => {
            serde_json::from_str::<Request>(&text).ok()
        }
        _ => None,
    };
    let Some(request) = request.filter(|r| {
        (8_000..=192_000).contains(&r.sample_rate) && r.sample_rate.is_multiple_of(100)
    }) else {
        error(&mut socket, "invalid_argument").await;
        return;
    };
    let Some(Message::Binary(payload)) = receive(&mut socket).await else {
        error(&mut socket, "invalid_argument").await;
        return;
    };
    if payload.is_empty()
        || !payload.len().is_multiple_of(4)
        || payload.len() > 4 * request.sample_rate as usize * MAX_REPLAY_SECONDS
    {
        error(&mut socket, "invalid_argument").await;
        return;
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel = CancelOnDrop(cancelled.clone());
    let (note, progress) = watch::channel(ReplayProgress {
        input_frames: payload.len() / 4,
        ..ReplayProgress::default()
    });
    let (finish, mut result) = oneshot::channel();
    let worker = std::thread::Builder::new()
        .name("vc-replay".into())
        .spawn(move || {
            let _permit = permit;
            let input = payload
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect();
            drop(payload);
            let stopped = || cancelled.load(Ordering::Acquire);
            let result = app
                .server_core
                .replay(request.sample_rate, input, request.options, stopped, |p| {
                    note.send_replace(p);
                })
                .map(|result| {
                    let wav = output_wav(request.sample_rate, &result.output);
                    let processed = result
                        .processed_input
                        .map(|samples| output_wav(request.sample_rate, &samples));
                    (
                        result.manifest,
                        wav,
                        result.f0_trace,
                        result.quality,
                        result.features,
                        result.layer,
                        processed,
                    )
                });
            let _ = finish.send(result);
        });
    if worker.is_err() {
        error(&mut socket, "internal").await;
        return;
    }
    let mut poll = tokio::time::interval(Duration::from_millis(200));
    poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let deadline = tokio::time::sleep(JOB_TIMEOUT);
    tokio::pin!(deadline);
    let outcome = loop {
        tokio::select! {
            message = socket.recv() => match message {
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return,
            },
            _ = &mut deadline => {
                _cancel.0.store(true, Ordering::Release);
                error(&mut socket, "timeout").await;
                return;
            }
            response = &mut result => break response,
            _ = poll.tick() => {
                let state = *progress.borrow();
                if !json_message(&mut socket, json!({ "type": "progress", "progress": state })).await {
                    return;
                }
            }
        }
    };
    match outcome {
        Ok(Ok((manifest, wav, trace, quality, features, layer, processed))) => {
            if json_message(
                &mut socket,
                json!({ "type": "result", "manifest": manifest, "f0_trace": trace, "quality": quality, "features": features, "layer": layer, "processed_wave": processed.is_some() }),
            )
            .await
                && send(&mut socket, Message::Binary(wav)).await
                && let Some(processed) = processed
            {
                send(&mut socket, Message::Binary(processed)).await;
            }
        }
        Ok(Err(ServerCoreError { code, .. })) => error(&mut socket, code).await,
        Err(_) => error(&mut socket, "internal").await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_wav_preserves_rate_length_and_float_samples() {
        let wave = output_wav(44_100, &[-0.25, 0.5, 1.0]);
        assert_eq!(wave.len(), 68);
        assert_eq!(&wave[0..4], b"RIFF");
        assert_eq!(&wave[4..8], &60_u32.to_le_bytes());
        assert_eq!(&wave[20..22], &3_u16.to_le_bytes());
        assert_eq!(&wave[24..28], &44_100_u32.to_le_bytes());
        assert_eq!(&wave[44..48], &3_u32.to_le_bytes());
        assert_eq!(&wave[52..56], &12_u32.to_le_bytes());
        assert_eq!(&wave[56..60], &(-0.25_f32).to_le_bytes());
        assert_eq!(&wave[60..64], &0.5_f32.to_le_bytes());
    }
}
