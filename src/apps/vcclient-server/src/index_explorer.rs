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
use server_core::ServerCoreError;
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    sync::{OwnedSemaphorePermit, mpsc},
    time::timeout,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Select {
    row: u64,
    centroid: bool,
}

struct Cancel(Arc<AtomicBool>);

impl Drop for Cancel {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) async fn upgrade(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    local_only(&app, peer)?;
    let permit = app.debug.slot.clone().try_acquire_owned().map_err(|_| {
        ApiError(
            StatusCode::CONFLICT,
            "conflict",
            "another debug session is active".into(),
        )
    })?;
    Ok(ws
        .max_message_size(1024)
        .max_frame_size(1024)
        .on_upgrade(move |socket| session(socket, app, permit))
        .into_response())
}

async fn send(socket: &mut WebSocket, value: Value) -> bool {
    timeout(
        Duration::from_secs(5),
        socket.send(Message::Text(value.to_string())),
    )
    .await
    .is_ok_and(|r| r.is_ok())
}

async fn session(mut socket: WebSocket, app: App, permit: OwnedSemaphorePermit) {
    let (requests, mut queries) = mpsc::channel::<Select>(1);
    let (responses, mut events) = mpsc::channel(1);
    let cancel = Arc::new(AtomicBool::new(false));
    let _cancel = Cancel(cancel.clone());
    let server = app.server_core.clone();
    let worker = std::thread::Builder::new().name("vc-index-explorer".into()).spawn(move || {
        let _permit = permit;
        let outcome = app.server_core.inspect_index(
            || cancel.load(Ordering::Acquire),
            |index, generation, revision, sha, stopped| {
                let (view, points) = index.view()?;
                let points: Vec<_> = points.iter().map(|p|
                    json!([p.row, p.id, p.list, p.list_size, p.position, p.centroid])
                ).collect();
                if responses.blocking_send(json!({
                    "type":"view", "schema_version":1,
                    "generation": generation, "revision": revision, "index_sha256": sha, "seed": view.seed,
                    "vectors": view.index.vectors, "lists": view.index.lists,
                    "nprobe": view.index.nprobe, "memory_bytes": view.index.memory_bytes,
                    "dimension":view.dimension, "neighbors": view.neighbors,
                    "max_list": view.max_list, "populated_lists": view.populated_lists,
                    "load_ms": view.load_ms, "projection_ms": view.projection_ms,
                    "explained":view.explained, "points":points,
                })).is_err() {
                    return Ok(());
                }
                while let Some(q) = queries.blocking_recv() {
                    if stopped() {
                        return Err(ServerCoreError::new("conflict", "index selection changed"));
                    }
                    let value = match index.select(q.row, q.centroid) {
                        Ok(result) => {
                            let hits: Vec<_> = result.hits.iter().take(result.hit_count as usize).map(|h|
                                json!([h.point.row, h.point.id, h.point.list, h.distance_squared, h.weight, h.point.position])
                            ).collect();
                            json!({
                                "type":"selection", "row":result.query.row, "centroid":q.centroid,
                                "query":result.query.position, "weighted":result.weighted,
                                "search_ms":result.search_ms, "hits":hits,
                            })
                        }
                        Err(error) => {
                            let error = ServerCoreError::from(error);
                            json!({"type":"query_error", "code":error.code})
                        }
                    };
                    if stopped() || responses.blocking_send(value).is_err() { break; }
                }
                Ok(())
            },
        );
        if let Err(error) = outcome {
            let _ = responses.blocking_send(json!({"type":"error","code":error.code}));
        }
    });
    if worker.is_err() {
        send(&mut socket, json!({"type":"error","code":"internal"})).await;
        return;
    }
    let deadline = tokio::time::sleep(Duration::from_secs(15 * 60));
    tokio::pin!(deadline);
    let initial = tokio::time::sleep(Duration::from_secs(120));
    tokio::pin!(initial);
    let mut ready = false;
    let mut searching = false;
    let mut generation = None;
    let mut reconcile = tokio::time::interval(Duration::from_millis(500));
    loop {
        tokio::select! {
            _ = &mut deadline => break,
            _ = reconcile.tick(), if ready => {
                if generation != Some(server.debug_generation()) {
                    send(&mut socket, json!({"type":"error","code":"conflict"})).await;
                    break;
                }
            }
            _ = &mut initial, if !ready => {
                send(&mut socket, json!({"type":"error","code":"timeout"})).await;
                break;
            }
            value = events.recv() => {
                let Some(value) = value else { break };
                let kind = value["type"].as_str();
                if kind == Some("view") { generation = value["generation"].as_u64(); }
                ready |= kind == Some("view");
                searching = false;
                let terminal = kind == Some("error");
                if !send(&mut socket, value).await || terminal { break; }
            }
            request = socket.recv() => match request {
                Some(Ok(Message::Text(text))) if ready && !searching => {
                    let Ok(select) = serde_json::from_str::<Select>(&text) else { break };
                    if requests.try_send(select).is_err() { break; }
                    searching = true;
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            }
        }
    }
}
