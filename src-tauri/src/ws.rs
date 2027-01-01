use crate::session::{V2SessionManager, V2WsHandle};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value as JsonValue, json};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

pub const V2_WS_FRAME_EVENT: &str = "v2-ws-frame";
pub const V2_WS_STATE_EVENT: &str = "v2-ws-state";
pub const V2_WS_CLOSED_EVENT: &str = "v2-ws-closed";

const WS_CONNECT_TIMEOUT_MS: u64 = 10_000;
const WS_AUTH_SEND_TIMEOUT_MS: u64 = 5_000;
const WS_AUTH_TIMEOUT_MS: u64 = 5_000;
const WS_DEFAULT_HEARTBEAT_MS: u64 = 25_000;
const WS_MIN_HEARTBEAT_MS: u64 = 5_000;
const WS_MAX_HEARTBEAT_MS: u64 = 120_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2WsFrameEventPayload {
    pub epoch: u64,
    pub frame: JsonValue,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2WsStateEventPayload {
    pub epoch: u64,
    pub state: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2WsClosedEventPayload {
    pub epoch: u64,
    pub code: Option<u16>,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2WsConnectInput {
    pub ws_url: String,
    pub ticket: String,
    pub session_epoch: u64,
}

async fn emit_state(app: &AppHandle, manager: &V2SessionManager, epoch: u64, state: &str) {
    if !manager.set_ws_state_for_epoch(epoch, state).await {
        return;
    }
    let _ = app.emit(
        V2_WS_STATE_EVENT,
        V2WsStateEventPayload {
            epoch,
            state: state.to_string(),
        },
    );
}

async fn connect_ws_with_timeout<F, T, E>(
    connect_fut: F,
    cancel_rx: &mut tokio::sync::watch::Receiver<u64>,
    epoch: u64,
    timeout: Duration,
) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, E>>,
    E: std::fmt::Display,
{
    tokio::select! {
        _ = V2SessionManager::wait_epoch_cancelled(cancel_rx, epoch) => {
            Err(format!("SESSION_EPOCH_STALE: ws connect cancelled epoch={epoch}"))
        }
        res = tokio::time::timeout(timeout, connect_fut) => {
            match res {
                Ok(Ok(stream)) => Ok(stream),
                Ok(Err(e)) => Err(format!("WS_CONNECT_FAILED: {e}")),
                Err(_) => Err(format!(
                    "WS_CONNECT_TIMEOUT: ws connect exceeded {}ms",
                    timeout.as_millis()
                )),
            }
        }
    }
}

async fn send_ws_auth_with_timeout<F, E>(
    send_fut: F,
    cancel_rx: &mut tokio::sync::watch::Receiver<u64>,
    epoch: u64,
    timeout: Duration,
) -> Result<(), String>
where
    F: std::future::Future<Output = Result<(), E>>,
    E: std::fmt::Display,
{
    tokio::select! {
        _ = V2SessionManager::wait_epoch_cancelled(cancel_rx, epoch) => {
            Err(format!("SESSION_EPOCH_STALE: ws auth cancelled epoch={epoch}"))
        }
        res = tokio::time::timeout(timeout, send_fut) => {
            match res {
                Ok(Ok(())) => Ok(()),
                Ok(Err(e)) => Err(format!("WS_AUTH_SEND_FAILED: {e}")),
                Err(_) => Err(format!(
                    "WS_AUTH_SEND_TIMEOUT: ws auth frame send exceeded {}ms",
                    timeout.as_millis()
                )),
            }
        }
    }
}

#[tauri::command]
pub async fn v2_ws_connect(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    input: V2WsConnectInput,
) -> Result<(), String> {
    let epoch = input.session_epoch;
    state.v2_session.require_epoch(epoch)?;

    let manager: Arc<V2SessionManager> = Arc::clone(&state.v2_session);
    let mut connect_cancel_rx = manager.subscribe_epoch_cancel();
    emit_state(&app_handle, &manager, epoch, "CONNECTING").await;

    let (ws_stream, _) = connect_ws_with_timeout(
        tokio_tungstenite::connect_async(&input.ws_url),
        &mut connect_cancel_rx,
        epoch,
        Duration::from_millis(WS_CONNECT_TIMEOUT_MS),
    )
    .await?;

    if manager.current_epoch() != epoch {
        return Err(format!("SESSION_EPOCH_STALE: ws connect epoch={epoch}"));
    }

    let (mut sink, mut stream) = ws_stream.split();
    emit_state(&app_handle, &manager, epoch, "AUTHENTICATING").await;

    // 建连 5 秒内首帧发送 ws.auth { ticket }，URL 不携带任何凭据
    let auth_frame = json!({
        "v": 2,
        "type": "ws.auth",
        "payload": { "ticket": input.ticket }
    })
    .to_string();

    send_ws_auth_with_timeout(
        sink.send(Message::Text(auth_frame.into())),
        &mut connect_cancel_rx,
        epoch,
        Duration::from_millis(WS_AUTH_SEND_TIMEOUT_MS),
    )
    .await?;

    let (outbound_tx, mut outbound_rx) = mpsc::unbounded_channel::<String>();
    let app_clone = app_handle.clone();
    let manager_clone = Arc::clone(&manager);
    let mut task_cancel_rx = manager.subscribe_epoch_cancel();
    let ping_tx = outbound_tx.clone();

    let task = tokio::spawn(async move {
        let mut is_ready = false;
        let mut heartbeat_ms = WS_DEFAULT_HEARTBEAT_MS;
        let auth_deadline = tokio::time::sleep(Duration::from_millis(WS_AUTH_TIMEOUT_MS));
        tokio::pin!(auth_deadline);

        let mut heartbeat_interval = tokio::time::interval(Duration::from_millis(heartbeat_ms));
        heartbeat_interval.tick().await; // skip immediate tick

        let mut close_code: Option<u16> = None;
        let mut close_reason: Option<String> = None;

        loop {
            tokio::select! {
                _ = V2SessionManager::wait_epoch_cancelled(&mut task_cancel_rx, epoch) => {
                    let _ = sink.close().await;
                    break;
                }
                _ = &mut auth_deadline, if !is_ready => {
                    close_code = Some(1008);
                    close_reason = Some("WS_AUTH_TIMEOUT".to_string());
                    let _ = sink.close().await;
                    break;
                }
                _ = heartbeat_interval.tick(), if is_ready => {
                    if manager_clone.current_epoch() != epoch {
                        break;
                    }
                    let ping_frame = json!({
                        "v": 2,
                        "type": "ws.ping",
                        "payload": { "ts": chrono::Utc::now().timestamp_millis() }
                    }).to_string();
                    if ping_tx.send(ping_frame).is_err() {
                        break;
                    }
                }
                Some(outgoing) = outbound_rx.recv() => {
                    if manager_clone.current_epoch() != epoch {
                        break;
                    }
                    if sink.send(Message::Text(outgoing.into())).await.is_err() {
                        break;
                    }
                }
                maybe_msg = stream.next() => {
                    if manager_clone.current_epoch() != epoch {
                        break;
                    }
                    match maybe_msg {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(frame) = serde_json::from_str::<JsonValue>(text.as_str()) {
                                if frame.get("type").and_then(|v| v.as_str()) == Some("ws.ready") {
                                    is_ready = true;
                                    if let Some(ms) = frame
                                        .get("payload")
                                        .and_then(|p| p.get("heartbeatIntervalMs"))
                                        .and_then(|v| v.as_u64())
                                    {
                                        heartbeat_ms = ms.clamp(WS_MIN_HEARTBEAT_MS, WS_MAX_HEARTBEAT_MS);
                                        heartbeat_interval = tokio::time::interval(Duration::from_millis(heartbeat_ms));
                                        heartbeat_interval.tick().await;
                                    }
                                    emit_state(&app_clone, &manager_clone, epoch, "READY").await;
                                }
                                let _ = app_clone.emit(
                                    V2_WS_FRAME_EVENT,
                                    V2WsFrameEventPayload { epoch, frame },
                                );
                            }
                        }
                        Some(Ok(Message::Close(frame_opt))) => {
                            if let Some(cf) = frame_opt {
                                close_code = Some(cf.code.into());
                                close_reason = Some(cf.reason.to_string());
                            }
                            break;
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = sink.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(_)) => {}
                        Some(Err(err)) => {
                            close_reason = Some(err.to_string());
                            break;
                        }
                        None => break,
                    }
                }
            }
        }

        if manager_clone.current_epoch() == epoch {
            emit_state(&app_clone, &manager_clone, epoch, "DISCONNECTED").await;
            let _ = app_clone.emit(
                V2_WS_CLOSED_EVENT,
                V2WsClosedEventPayload {
                    epoch,
                    code: close_code,
                    reason: close_reason,
                },
            );
        }
    });

    manager
        .bind_ws_for_epoch(
            epoch,
            V2WsHandle {
                epoch,
                outbound_tx,
                task,
            },
        )
        .await?;

    Ok(())
}

#[tauri::command]
pub async fn v2_ws_disconnect(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<(), String> {
    state
        .v2_session
        .disconnect_ws_for_epoch(session_epoch)
        .await
}

#[tauri::command]
pub async fn v2_ws_send(
    state: State<'_, crate::AppData>,
    frame_json: String,
    session_epoch: u64,
) -> Result<(), String> {
    state
        .v2_session
        .send_ws_text(session_epoch, frame_json)
        .await
}

#[tauri::command]
pub async fn v2_ws_get_state(state: State<'_, crate::AppData>) -> Result<String, String> {
    Ok(state.v2_session.get_ws_state().await)
}

#[cfg(test)]
mod tests {
    use super::{
        WS_AUTH_SEND_TIMEOUT_MS, WS_CONNECT_TIMEOUT_MS, connect_ws_with_timeout,
        send_ws_auth_with_timeout,
    };
    use std::time::Duration;
    use tokio::sync::watch;

    #[test]
    fn timeout_constants_match_contract() {
        assert_eq!(WS_CONNECT_TIMEOUT_MS, 10_000);
        assert_eq!(WS_AUTH_SEND_TIMEOUT_MS, 5_000);
    }

    #[tokio::test]
    async fn connect_ws_with_timeout_returns_explicit_timeout_error() {
        let (_tx, mut rx) = watch::channel(1_u64);
        let err = connect_ws_with_timeout(
            std::future::pending::<Result<(), &'static str>>(),
            &mut rx,
            1,
            Duration::from_millis(20),
        )
        .await
        .expect_err("pending connect must time out");
        assert!(err.starts_with("WS_CONNECT_TIMEOUT:"), "got: {err}");
    }

    #[tokio::test]
    async fn connect_ws_with_timeout_maps_error_and_cancellation() {
        let (tx, mut rx) = watch::channel(1_u64);
        let err = connect_ws_with_timeout(
            async { Err::<(), _>("refused") },
            &mut rx,
            1,
            Duration::from_millis(100),
        )
        .await
        .expect_err("connect failure must map to WS_CONNECT_FAILED");
        assert!(err.starts_with("WS_CONNECT_FAILED:"), "got: {err}");

        let _ = tx.send(2);
        let stale = connect_ws_with_timeout(
            std::future::pending::<Result<(), &'static str>>(),
            &mut rx,
            1,
            Duration::from_secs(1),
        )
        .await
        .expect_err("epoch change must cancel connect");
        assert!(stale.starts_with("SESSION_EPOCH_STALE:"), "got: {stale}");
    }

    #[tokio::test]
    async fn send_ws_auth_with_timeout_returns_explicit_timeout_error() {
        let (_tx, mut rx) = watch::channel(1_u64);
        let err = send_ws_auth_with_timeout(
            std::future::pending::<Result<(), &'static str>>(),
            &mut rx,
            1,
            Duration::from_millis(20),
        )
        .await
        .expect_err("pending auth send must time out");
        assert!(err.starts_with("WS_AUTH_SEND_TIMEOUT:"), "got: {err}");
    }

    #[tokio::test]
    async fn send_ws_auth_with_timeout_maps_error_success_and_cancellation() {
        let (tx, mut rx) = watch::channel(1_u64);
        send_ws_auth_with_timeout(
            async { Ok::<(), &'static str>(()) },
            &mut rx,
            1,
            Duration::from_millis(100),
        )
        .await
        .expect("immediate auth send must succeed");

        let err = send_ws_auth_with_timeout(
            async { Err::<(), _>("broken pipe") },
            &mut rx,
            1,
            Duration::from_millis(100),
        )
        .await
        .expect_err("send failure must map to WS_AUTH_SEND_FAILED");
        assert!(err.starts_with("WS_AUTH_SEND_FAILED:"), "got: {err}");

        let _ = tx.send(2);
        let stale = send_ws_auth_with_timeout(
            std::future::pending::<Result<(), &'static str>>(),
            &mut rx,
            1,
            Duration::from_secs(1),
        )
        .await
        .expect_err("epoch change must cancel auth send");
        assert!(stale.starts_with("SESSION_EPOCH_STALE:"), "got: {stale}");
    }
}
