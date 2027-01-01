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
                    log_network(
                        method.as_str(),
                        &path_for_log,
                        None,
                        started.elapsed().as_millis() as u64,
                        Some(&err.to_string()),
                        NetworkLogMeta::default(),
                    );
                    return Err(format!("NETWORK_ERROR: {err}"));
                }
            }
        }
    } else {
        match req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                log_network(
                    method.as_str(),
                    &path_for_log,
                    None,
                    started.elapsed().as_millis() as u64,
                    Some(&err.to_string()),
                    NetworkLogMeta::default(),
                );
                return Err(format!("NETWORK_ERROR: {err}"));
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
                    log_network(
                        method.as_str(),
                        &path_for_log,
                        Some(status),
                        started.elapsed().as_millis() as u64,
                        Some(&err.to_string()),
                        NetworkLogMeta {
                            body_len: None,
                            content_type: resp_content_type.as_deref(),
                            final_url_path: Some(final_url_path.as_str()),
                        },
                    );
                    return Err(format!("NETWORK_BODY_ERROR: {err}"));
                }
            }
        }
    } else {
        match response.text().await {
            Ok(text) => text,
            Err(err) => {
                log_network(
                    method.as_str(),
                    &path_for_log,
                    Some(status),
                    started.elapsed().as_millis() as u64,
                    Some(&err.to_string()),
                    NetworkLogMeta {
                        body_len: None,
                        content_type: resp_content_type.as_deref(),
                        final_url_path: Some(final_url_path.as_str()),
                    },
                );
                return Err(format!("NETWORK_BODY_ERROR: {err}"));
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
