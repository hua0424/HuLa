use crate::network_log::{NetworkLogMeta, log_network};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::collections::HashMap;
use std::str::FromStr;
use std::time::{Duration, Instant};
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2HttpRequestInput {
    pub method: String,
    pub url: String,
    pub query: Option<HashMap<String, String>>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<JsonValue>,
    pub require_auth: bool,
    pub session_epoch: u64,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2HttpResponseOutput {
    pub status: u16,
    pub request_id: String,
    pub body_text: String,
}

#[tauri::command]
pub async fn v2_http_request(
    state: State<'_, crate::AppData>,
    input: V2HttpRequestInput,
) -> Result<V2HttpResponseOutput, String> {
    let bearer_token = if input.require_auth {
        let binding = state
            .v2_session
            .get_binding_for_epoch(input.session_epoch)
            .await?;
        binding.access_token
    } else {
        None
    };

    let method = reqwest::Method::from_str(&input.method.to_uppercase())
        .map_err(|_| format!("不支持的 HTTP 方法: {}", input.method))?;

    let mut url = reqwest::Url::parse(&input.url)
        .map_err(|e| format!("无效的请求 URL ({}): {e}", input.url))?;
    if let Some(query) = &input.query {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, v);
        }
    }

    let request_id = input
        .headers
        .as_ref()
        .and_then(|h| {
            h.iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("x-request-id"))
                .map(|(_, v)| v.clone())
        })
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let mut req = state
        .v2_session
        .http_client()
        .request(method.clone(), url.clone())
        .header("X-Request-Id", &request_id)
        .header("Accept", "application/json");

    if let Some(token) = bearer_token {
        req = req.header("Authorization", format!("Bearer {token}"));
    }
    if let Some(headers) = &input.headers {
        for (k, v) in headers {
            if k.eq_ignore_ascii_case("authorization") || k.eq_ignore_ascii_case("x-request-id") {
                continue;
            }
            req = req.header(k, v);
        }
    }
    if let Some(body) = &input.body {
        req = req.json(body);
    }
    if let Some(timeout_ms) = input.timeout_ms.filter(|ms| *ms > 0) {
        req = req.timeout(Duration::from_millis(timeout_ms));
    }

    let started = Instant::now();
    let path_for_log = url.path().to_string();
    let mut cancel_rx = state.v2_session.subscribe_epoch_cancel();

    let response = if input.require_auth {
        tokio::select! {
            _ = crate::session::V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, input.session_epoch) => {
                return Err(format!("SESSION_EPOCH_STALE: http aborted epoch={}", input.session_epoch));
            }
            res = req.send() => match res {
                Ok(resp) => resp,
                Err(err) => {
                    if state.v2_session.current_epoch() != input.session_epoch {
                        return Err(format!("SESSION_EPOCH_STALE: http aborted epoch={}", input.session_epoch));
                    }
                    let safe_err = err.without_url().to_string();
                    log_network(
                        method.as_str(),
                        &path_for_log,
                        None,
                        started.elapsed().as_millis() as u64,
                        Some(&safe_err),
                        NetworkLogMeta::default(),
                    );
                    return Err(format!("NETWORK_ERROR: {safe_err}"));
                }
            }
        }
    } else {
        match req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                let safe_err = err.without_url().to_string();
                log_network(
                    method.as_str(),
                    &path_for_log,
                    None,
                    started.elapsed().as_millis() as u64,
                    Some(&safe_err),
                    NetworkLogMeta::default(),
                );
                return Err(format!("NETWORK_ERROR: {safe_err}"));
            }
        }
    };

    let status = response.status().as_u16();
    let resp_content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let final_url_path = response.url().path().to_string();
    let resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or(request_id);

    let body_text = if input.require_auth {
        tokio::select! {
            _ = crate::session::V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, input.session_epoch) => {
                return Err(format!("SESSION_EPOCH_STALE: http body aborted epoch={}", input.session_epoch));
            }
            res = response.text() => match res {
                Ok(text) => text,
                Err(err) => {
                    if state.v2_session.current_epoch() != input.session_epoch {
                        return Err(format!("SESSION_EPOCH_STALE: http body aborted epoch={}", input.session_epoch));
                    }
                    let safe_err = err.without_url().to_string();
                    log_network(
                        method.as_str(),
                        &path_for_log,
                        Some(status),
                        started.elapsed().as_millis() as u64,
                        Some(&safe_err),
                        NetworkLogMeta {
                            body_len: None,
                            content_type: resp_content_type.as_deref(),
                            final_url_path: Some(final_url_path.as_str()),
                        },
                    );
                    return Err(format!("NETWORK_BODY_ERROR: {safe_err}"));
                }
            }
        }
    } else {
        match response.text().await {
            Ok(text) => text,
            Err(err) => {
                let safe_err = err.without_url().to_string();
                log_network(
                    method.as_str(),
                    &path_for_log,
                    Some(status),
                    started.elapsed().as_millis() as u64,
                    Some(&safe_err),
                    NetworkLogMeta {
                        body_len: None,
                        content_type: resp_content_type.as_deref(),
                        final_url_path: Some(final_url_path.as_str()),
                    },
                );
                return Err(format!("NETWORK_BODY_ERROR: {safe_err}"));
            }
        }
    };

    log_network(
        method.as_str(),
        &path_for_log,
        Some(status),
        started.elapsed().as_millis() as u64,
        if status >= 400 {
            Some("http_error")
        } else if !(200..300).contains(&status) {
            Some("http_non_2xx")
        } else {
            None
        },
        NetworkLogMeta {
            body_len: Some(body_text.len()),
            content_type: resp_content_type.as_deref(),
            final_url_path: Some(final_url_path.as_str()),
        },
    );

    if input.require_auth {
        state.v2_session.require_epoch(input.session_epoch)?;
    }

    Ok(V2HttpResponseOutput {
        status,
        request_id: resp_request_id,
        body_text,
    })
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn reqwest_without_url_strips_userinfo_and_query_from_send_and_body_errors() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // 1) 请求发送失败（对端立即断开）：without_url() 必须剥离 userinfo 与 query
        let send_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let send_port = send_listener.local_addr().unwrap().port();
        let send_server = tokio::spawn(async move {
            if let Ok((stream, _)) = send_listener.accept().await {
                drop(stream);
            }
        });
        let secret_send_url = format!(
            "http://alice:secret_send_pw@127.0.0.1:{send_port}/api/v2/auth/login?token=secret_send_q&sig=presign1"
        );
        let send_err = client.get(&secret_send_url).send().await.unwrap_err();
        let raw_send_msg = send_err.to_string();
        assert!(
            raw_send_msg.contains("secret_send_q") || raw_send_msg.contains("secret_send_pw"),
            "expected raw reqwest error to contain URL secrets before stripping, got: {raw_send_msg}"
        );
        let safe_send_msg = send_err.without_url().to_string();
        assert!(!safe_send_msg.contains("secret_send_pw"));
        assert!(!safe_send_msg.contains("secret_send_q"));
        assert!(!safe_send_msg.contains("presign1"));
        assert!(!safe_send_msg.contains("alice"));
        let _ = send_server.await;

        // 2) 200 读体断流失败：without_url() 同样剥离 userinfo 与 query
        let body_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let body_port = body_listener.local_addr().unwrap().port();
        let body_server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = body_listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{\"a\":")
                    .await;
                let _ = stream.shutdown().await;
            }
        });
        let secret_body_url = format!(
            "http://bob:secret_body_pw@127.0.0.1:{body_port}/api/v2/rooms?access_token=secret_body_q"
        );
        let resp = client.get(&secret_body_url).send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        let body_err = resp.text().await.unwrap_err();
        let safe_body_msg = body_err.without_url().to_string();
        assert!(!safe_body_msg.is_empty());
        assert!(!safe_body_msg.contains("secret_body_pw"));
        assert!(!safe_body_msg.contains("secret_body_q"));
        assert!(!safe_body_msg.contains("bob"));
        let _ = body_server.await;
    }
}
