use crate::scope::{AccountPaths, safe_remove_temp_file, validate_path_within_dir};
use crate::session::V2SessionManager;
use crate::storage;
use bytes::Bytes;
use entity::V2AttachmentRecord;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const V2_UPLOAD_PROGRESS_EVENT: &str = "v2-upload-progress";
pub const MIN_ATTACHMENT_BYTES: u64 = 1;
pub const MAX_ATTACHMENT_BYTES: u64 = 52_428_800; // 50 * 1024 * 1024 inclusive
pub const MAX_AVATAR_BYTES: u64 = 2 * 1024 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;
pub const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;
const MAX_UPLOAD_RESPONSE_BYTES: usize = 256 * 1024;
pub const DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// RAII 临时 `.part` 文件守卫：任何错误、取消、Future drop 或切号中断均自动安全清理 `tmp/` 中的 `.part` 文件；
/// 仅在原子 `rename` 落盘到 `attachments/` 成功后调用 `disarm()`。
struct TempPartGuard {
    path: PathBuf,
    tmp_dir: PathBuf,
    armed: bool,
}

impl TempPartGuard {
    fn new(path: PathBuf, tmp_dir: PathBuf) -> Self {
        Self {
            path,
            tmp_dir,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempPartGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = safe_remove_temp_file(&self.path, &self.tmp_dir);
        }
    }
}

/// 转移取消守卫：函数返回或 Future 被 drop 时自动注销 `active_transfers` 槽位。
struct TransferRegistryGuard {
    manager: Arc<V2SessionManager>,
    transfer_id: String,
}

impl TransferRegistryGuard {
    fn new(manager: &Arc<V2SessionManager>, transfer_id: String) -> Self {
        Self {
            manager: Arc::clone(manager),
            transfer_id,
        }
    }
}

impl Drop for TransferRegistryGuard {
    fn drop(&mut self) {
        self.manager.unregister_transfer(&self.transfer_id);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2UploadProgressPayload {
    pub upload_id: String,
    pub session_epoch: u64,
    pub loaded: u64,
    pub total: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2UploadMultipartInput {
    pub upload_id: String,
    pub url: String,
    pub file_path: String,
    pub file_name: String,
    pub content_type: Option<String>,
    pub field_name: Option<String>,
    pub is_avatar: bool,
    pub session_epoch: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2UploadMultipartOutput {
    pub status: u16,
    pub request_id: String,
    pub body_text: String,
    pub local_sha256: String,
    pub byte_size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2UploadPresignedPutInput {
    pub upload_id: String,
    pub upload_url: String,
    #[serde(default)]
    pub upload_headers: std::collections::HashMap<String, String>,
    pub file_path: String,
    pub session_epoch: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2UploadPresignedPutOutput {
    pub status: u16,
    pub request_id: String,
    pub body_text: String,
    pub byte_size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2DownloadAttachmentInput {
    pub url: String,
    pub attachment_id: String,
    pub room_id: String,
    pub file_name: String,
    pub content_type: String,
    pub expires_at: Option<String>,
    #[serde(default)]
    pub transfer_id: Option<String>,
    pub session_epoch: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2DownloadAttachmentOutput {
    pub status: u16,
    pub request_id: String,
    pub local_path: Option<String>,
    pub rel_path: Option<String>,
    pub byte_size: u64,
    pub error_body: Option<String>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn wait_stream_idle_timeout(last_activity_ms: &AtomicU64, idle_timeout: Duration) {
    let timeout_ms = idle_timeout.as_millis().max(1) as u64;
    loop {
        let last = last_activity_ms.load(Ordering::Relaxed);
        let elapsed = now_epoch_ms().saturating_sub(last);
        if elapsed >= timeout_ms {
            return;
        }
        let remain = (timeout_ms - elapsed).max(10);
        tokio::time::sleep(Duration::from_millis(remain)).await;
    }
}

/// 严格净化展示文件名：剥离路径分隔符 (`/` `\`)、上级目录穿越 (`..`) 与控制字符，防头注入与路径穿越。
pub fn sanitize_display_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .replace("..", "");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\' && *c != '\0')
        .take(200)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "attachment.bin".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_filename_ext(file_name: &str) -> String {
    let sanitized = sanitize_display_filename(file_name);
    let ext = Path::new(&sanitized)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let safe: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    if safe.is_empty() {
        "bin".to_string()
    } else {
        safe.to_ascii_lowercase()
    }
}

fn fallback_http_error_body(status: u16, request_id: &str, raw_body: &str) -> String {
    if !raw_body.trim().is_empty() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_body) {
            if val
                .get("error")
                .and_then(|e| e.get("code"))
                .and_then(|c| c.as_str())
                .is_some()
            {
                return raw_body.to_string();
            }
        }
    }
    let (code, message) = match status {
        401 => ("AUTH_EXPIRED", "会话已过期，请重新登录"),
        404 => ("ATTACHMENT_NOT_FOUND", "附件不存在或无权访问"),
        410 => ("ATTACHMENT_EXPIRED", "附件已过期，未缓存到本地"),
        413 => ("ATTACHMENT_TOO_LARGE", "附件大小超出 50 MiB 上限"),
        503 => ("ATTACHMENT_UNAVAILABLE", "附件存储暂不可用，请稍后重试"),
        _ => {
            if !raw_body.trim().is_empty() {
                return raw_body.to_string();
            }
            return serde_json::json!({
                "requestId": request_id,
                "error": { "code": format!("HTTP_{status}"), "message": format!("HTTP {status}") }
            })
            .to_string();
        }
    };
    serde_json::json!({
        "requestId": request_id,
        "error": { "code": code, "message": message }
    })
    .to_string()
}

fn is_forbidden_presigned_put_header(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "authorization" | "cookie" | "x-csrf-token" | "x-request-id" | "host" | "content-length"
    )
}

fn sanitize_attachment_id(attachment_id: &str) -> String {
    let safe: String = attachment_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if safe.is_empty() {
        crate::scope::sha256_hex(attachment_id.as_bytes())[..24].to_string()
    } else {
        safe
    }
}

/// 受有界字节上限 + 传输取消 + sessionEpoch 变更 + 单块空闲超时保护的 HTTP 响应体读取器，
/// 统一用于上传与下载的非 2xx 错误体及受限元数据响应体，杜绝慢速/卡死服务端或超大错误体挂起/OOM。
#[allow(clippy::too_many_arguments)]
async fn read_bounded_response_text(
    response: reqwest::Response,
    manager: &Arc<V2SessionManager>,
    epoch: u64,
    epoch_cancel_rx: &mut tokio::sync::watch::Receiver<u64>,
    transfer_cancel_rx: &mut tokio::sync::watch::Receiver<bool>,
    idle_timeout: Duration,
    max_bytes: usize,
    timeout_err_prefix: &str,
    body_err_prefix: &str,
) -> Result<String, String> {
    let mut stream = response.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    loop {
        if manager.current_epoch() != epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: response body aborted epoch={epoch}"
            ));
        }
        if *transfer_cancel_rx.borrow() {
            return Err("TRANSFER_CANCELLED: 传输已取消".into());
        }

        let next_chunk = tokio::select! {
            biased;
            _ = V2SessionManager::wait_epoch_cancelled(epoch_cancel_rx, epoch) => {
                return Err(format!("SESSION_EPOCH_STALE: response body aborted epoch={epoch}"));
            }
            _ = V2SessionManager::wait_transfer_cancelled(transfer_cancel_rx) => {
                if manager.current_epoch() != epoch {
                    return Err(format!("SESSION_EPOCH_STALE: response body aborted epoch={epoch}"));
                }
                return Err("TRANSFER_CANCELLED: 传输已取消".into());
            }
            res = tokio::time::timeout(idle_timeout, stream.next()) => {
                match res {
                    Ok(item) => item,
                    Err(_) => return Err(format!("{timeout_err_prefix}: 读取响应体超时")),
                }
            }
        };

        let Some(chunk_res) = next_chunk else {
            break;
        };
        if manager.current_epoch() != epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: response body aborted epoch={epoch}"
            ));
        }
        if *transfer_cancel_rx.borrow() {
            return Err("TRANSFER_CANCELLED: 传输已取消".into());
        }
        let chunk = chunk_res.map_err(|e| format!("{body_err_prefix}: {e}"))?;
        let remaining = max_bytes.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        if chunk.len() >= remaining {
            buf.extend_from_slice(&chunk[..remaining]);
            break;
        }
        buf.extend_from_slice(&chunk);
    }

    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// 将上传输入路径（常规本地路径或 iOS `file://` percent-encoded URL）归一为本地 `PathBuf`。
/// 仅守硬不变量：拒绝空串/纯空白、拒绝非 `file://` URI scheme、拒绝畸形 `file://` URL。
pub(crate) fn resolve_local_input_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("UPLOAD_INVALID_PATH: 本地文件路径不能为空".into());
    }

    // 检测 RFC 3986 URI scheme（长度 >= 2，避免把 Windows 盘符 `C:\...` 误判为 scheme）
    if let Some(colon_idx) = trimmed.find(':') {
        let prefix = &trimmed[..colon_idx];
        let is_uri_scheme = prefix.len() >= 2
            && !prefix.contains('/')
            && !prefix.contains('\\')
            && prefix
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphabetic())
            && prefix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));

        if is_uri_scheme {
            if !prefix.eq_ignore_ascii_case("file") {
                return Err(format!(
                    "UPLOAD_INVALID_PATH: 不支持的路径协议 ({prefix}://)"
                ));
            }
            let parsed = url::Url::parse(trimmed)
                .map_err(|e| format!("UPLOAD_INVALID_PATH: 无效的 file:// URL: {e}"))?;
            if parsed.scheme() != "file" {
                return Err(format!(
                    "UPLOAD_INVALID_PATH: 不支持的路径协议 ({}://)",
                    parsed.scheme()
                ));
            }
            return parsed
                .to_file_path()
                .map_err(|()| "UPLOAD_INVALID_PATH: 无法将 file:// URL 解析为本地路径".into());
        }
    }

    Ok(PathBuf::from(trimmed))
}

pub async fn upload_multipart_core(
    manager: &Arc<V2SessionManager>,
    input: V2UploadMultipartInput,
    chunk_idle_timeout: Duration,
    on_progress: Option<Arc<dyn Fn(V2UploadProgressPayload) + Send + Sync>>,
) -> Result<V2UploadMultipartOutput, String> {
    // 提前至首个 await 之前注册传输句柄并消费可能先到达的预取消标记
    let mut transfer_cancel_rx = manager.register_transfer(&input.upload_id);
    let _transfer_guard = TransferRegistryGuard::new(manager, input.upload_id.clone());
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let binding = manager.get_binding_for_epoch(input.session_epoch).await?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let path = resolve_local_input_path(&input.file_path)?;
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("读取本地文件失败 ({}): {e}", input.file_path))?;
    if !metadata.is_file() {
        return Err("UPLOAD_INVALID_FILE: 目标不是常规文件".into());
    }
    let total_size = metadata.len();
    let max_bytes = if input.is_avatar {
        MAX_AVATAR_BYTES
    } else {
        MAX_ATTACHMENT_BYTES
    };
    if total_size < MIN_ATTACHMENT_BYTES {
        return Err("FILE_EMPTY: 空文件 (0 B) 不允许上传".into());
    }
    if total_size > max_bytes {
        return Err(format!(
            "FILE_TOO_LARGE: byteSize={total_size} exceeds limit={max_bytes}"
        ));
    }

    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| format!("打开本地文件失败 ({}): {e}", input.file_path))?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let loaded = Arc::new(AtomicU64::new(0));
    let last_activity_ms = Arc::new(AtomicU64::new(now_epoch_ms()));
    let hasher = Arc::new(std::sync::Mutex::new(Sha256::new()));
    let loaded_clone = Arc::clone(&loaded);
    let last_activity_clone = Arc::clone(&last_activity_ms);
    let hasher_clone = Arc::clone(&hasher);
    let manager_clone = Arc::clone(manager);
    let upload_id = input.upload_id.clone();
    let epoch = input.session_epoch;
    let stream_cancel_rx = transfer_cancel_rx.clone();

    let stream = futures_util::stream::try_unfold(file, move |mut f| {
        let loaded_ref = Arc::clone(&loaded_clone);
        let activity_ref = Arc::clone(&last_activity_clone);
        let hasher_ref = Arc::clone(&hasher_clone);
        let mgr_ref = Arc::clone(&manager_clone);
        let progress_cb = on_progress.clone();
        let uid = upload_id.clone();
        let cancel_rx = stream_cancel_rx.clone();
        async move {
            if mgr_ref.current_epoch() != epoch {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "SESSION_EPOCH_STALE",
                ));
            }
            if *cancel_rx.borrow() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "TRANSFER_CANCELLED",
                ));
            }
            let mut buf = vec![0_u8; STREAM_CHUNK_SIZE];
            let n = f.read(&mut buf).await?;
            if n == 0 {
                return Ok::<Option<(Bytes, tokio::fs::File)>, std::io::Error>(None);
            }
            if mgr_ref.current_epoch() != epoch {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "SESSION_EPOCH_STALE",
                ));
            }
            if *cancel_rx.borrow() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "TRANSFER_CANCELLED",
                ));
            }
            buf.truncate(n);
            let current = loaded_ref.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
            if current > max_bytes {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("FILE_TOO_LARGE: streamed={current} exceeds limit={max_bytes}"),
                ));
            }
            activity_ref.store(now_epoch_ms(), Ordering::Relaxed);
            if let Ok(mut guard) = hasher_ref.lock() {
                guard.update(&buf);
            }
            if let Some(cb) = progress_cb {
                cb(V2UploadProgressPayload {
                    upload_id: uid,
                    session_epoch: epoch,
                    loaded: current,
                    total: total_size,
                });
            }
            Ok(Some((Bytes::from(buf), f)))
        }
    });

    let safe_file_name = sanitize_display_filename(&input.file_name);
    let body = reqwest::Body::wrap_stream(stream);
    let mut part =
        reqwest::multipart::Part::stream_with_length(body, total_size).file_name(safe_file_name);
    if let Some(mime) = input
        .content_type
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        part = part
            .mime_str(mime)
            .map_err(|e| format!("无效的 MIME 类型 ({mime}): {e}"))?;
    }

    let field_name = input
        .field_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "file".to_string());
    let form = reqwest::multipart::Form::new().part(field_name, part);

    let request_id = uuid::Uuid::new_v4().to_string();
    let mut req = manager
        .streaming_client()
        .post(&input.url)
        .header("X-Request-Id", &request_id)
        .multipart(form);
    if let Some(token) = binding.access_token.as_ref() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    let mut cancel_rx = manager.subscribe_epoch_cancel();
    let response = tokio::select! {
        biased;
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
        }
        _ = V2SessionManager::wait_transfer_cancelled(&mut transfer_cancel_rx) => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
            }
            return Err("TRANSFER_CANCELLED: 上传已取消".into());
        }
        _ = wait_stream_idle_timeout(&last_activity_ms, chunk_idle_timeout) => {
            return Err("UPLOAD_IDLE_TIMEOUT: 流式上传空闲超时".into());
        }
        res = req.send() => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
            }
            if *transfer_cancel_rx.borrow() {
                return Err("TRANSFER_CANCELLED: 上传已取消".into());
            }
            res.map_err(|e| format!("UPLOAD_NETWORK_ERROR: {e}"))?
        }
    };

    let status = response.status().as_u16();
    let resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or(request_id);

    let body_cap = if status >= 400 {
        MAX_ERROR_BODY_BYTES
    } else {
        MAX_UPLOAD_RESPONSE_BYTES
    };
    let raw_body_text = read_bounded_response_text(
        response,
        manager,
        epoch,
        &mut cancel_rx,
        &mut transfer_cancel_rx,
        chunk_idle_timeout,
        body_cap,
        "UPLOAD_IDLE_TIMEOUT",
        "UPLOAD_BODY_ERROR",
    )
    .await?;

    let body_text = if status >= 400 {
        fallback_http_error_body(status, &resp_request_id, &raw_body_text)
    } else {
        raw_body_text
    };

    manager.require_epoch(epoch)?;

    let local_sha256 = {
        let mut guard = hasher.lock().map_err(|_| "sha256 lock poisoned")?;
        let digest = std::mem::replace(&mut *guard, Sha256::new()).finalize();
        let mut hex = String::with_capacity(digest.len() * 2);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02x}");
        }
        hex
    };

    Ok(V2UploadMultipartOutput {
        status,
        request_id: resp_request_id,
        body_text,
        local_sha256,
        byte_size: total_size,
    })
}

/// 无 Authorization / Cookie / CSRF 头的流式 Presigned PUT 上传（#624 直传 OSS 暂存区），
/// 仅转发服务端签发的 upload_headers，支持进度回报、分块空闲超时、显式取消与切号实时中断。
pub async fn upload_presigned_put_core(
    manager: &Arc<V2SessionManager>,
    input: V2UploadPresignedPutInput,
    chunk_idle_timeout: Duration,
    on_progress: Option<Arc<dyn Fn(V2UploadProgressPayload) + Send + Sync>>,
) -> Result<V2UploadPresignedPutOutput, String> {
    let mut transfer_cancel_rx = manager.register_transfer(&input.upload_id);
    let _transfer_guard = TransferRegistryGuard::new(manager, input.upload_id.clone());
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let _binding = manager.get_binding_for_epoch(input.session_epoch).await?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let path = resolve_local_input_path(&input.file_path)?;
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("读取本地文件失败 ({}): {e}", input.file_path))?;
    if !metadata.is_file() {
        return Err("UPLOAD_INVALID_FILE: 目标不是常规文件".into());
    }
    let total_size = metadata.len();
    if total_size < MIN_ATTACHMENT_BYTES {
        return Err("FILE_EMPTY: 空文件 (0 B) 不允许上传".into());
    }
    if total_size > MAX_ATTACHMENT_BYTES {
        return Err(format!(
            "FILE_TOO_LARGE: byteSize={total_size} exceeds limit={MAX_ATTACHMENT_BYTES}"
        ));
    }

    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| format!("打开本地文件失败 ({}): {e}", input.file_path))?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 上传已取消".into());
    }

    let loaded = Arc::new(AtomicU64::new(0));
    let last_activity_ms = Arc::new(AtomicU64::new(now_epoch_ms()));
    let loaded_clone = Arc::clone(&loaded);
    let last_activity_clone = Arc::clone(&last_activity_ms);
    let manager_clone = Arc::clone(manager);
    let upload_id = input.upload_id.clone();
    let epoch = input.session_epoch;
    let stream_cancel_rx = transfer_cancel_rx.clone();

    let stream = futures_util::stream::try_unfold(file, move |mut f| {
        let loaded_ref = Arc::clone(&loaded_clone);
        let activity_ref = Arc::clone(&last_activity_clone);
        let mgr_ref = Arc::clone(&manager_clone);
        let progress_cb = on_progress.clone();
        let uid = upload_id.clone();
        let cancel_rx = stream_cancel_rx.clone();
        async move {
            if mgr_ref.current_epoch() != epoch {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "SESSION_EPOCH_STALE",
                ));
            }
            if *cancel_rx.borrow() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "TRANSFER_CANCELLED",
                ));
            }
            let mut buf = vec![0_u8; STREAM_CHUNK_SIZE];
            let n = f.read(&mut buf).await?;
            if n == 0 {
                return Ok::<Option<(Bytes, tokio::fs::File)>, std::io::Error>(None);
            }
            if mgr_ref.current_epoch() != epoch {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "SESSION_EPOCH_STALE",
                ));
            }
            if *cancel_rx.borrow() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "TRANSFER_CANCELLED",
                ));
            }
            buf.truncate(n);
            let current = loaded_ref.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
            if current > MAX_ATTACHMENT_BYTES {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "FILE_TOO_LARGE: streamed={current} exceeds limit={MAX_ATTACHMENT_BYTES}"
                    ),
                ));
            }
            activity_ref.store(now_epoch_ms(), Ordering::Relaxed);
            if let Some(cb) = progress_cb {
                cb(V2UploadProgressPayload {
                    upload_id: uid,
                    session_epoch: epoch,
                    loaded: current,
                    total: total_size,
                });
            }
            Ok(Some((Bytes::from(buf), f)))
        }
    });

    let body = reqwest::Body::wrap_stream(stream);
    let mut req = manager
        .streaming_client()
        .put(&input.upload_url)
        .header(reqwest::header::CONTENT_LENGTH, total_size)
        .body(body);

    for (raw_key, raw_val) in &input.upload_headers {
        let key = raw_key.trim();
        if key.is_empty() || is_forbidden_presigned_put_header(key) {
            continue;
        }
        req = req.header(key, raw_val);
    }

    let mut cancel_rx = manager.subscribe_epoch_cancel();
    let response = tokio::select! {
        biased;
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
        }
        _ = V2SessionManager::wait_transfer_cancelled(&mut transfer_cancel_rx) => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
            }
            return Err("TRANSFER_CANCELLED: 上传已取消".into());
        }
        _ = wait_stream_idle_timeout(&last_activity_ms, chunk_idle_timeout) => {
            return Err("UPLOAD_IDLE_TIMEOUT: 流式上传空闲超时".into());
        }
        res = req.send() => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
            }
            if *transfer_cancel_rx.borrow() {
                return Err("TRANSFER_CANCELLED: 上传已取消".into());
            }
            res.map_err(|e| format!("UPLOAD_NETWORK_ERROR: {e}"))?
        }
    };

    let status = response.status().as_u16();
    let resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let body_cap = if status >= 400 {
        MAX_ERROR_BODY_BYTES
    } else {
        MAX_UPLOAD_RESPONSE_BYTES
    };
    let raw_body_text = read_bounded_response_text(
        response,
        manager,
        epoch,
        &mut cancel_rx,
        &mut transfer_cancel_rx,
        chunk_idle_timeout,
        body_cap,
        "UPLOAD_IDLE_TIMEOUT",
        "UPLOAD_BODY_ERROR",
    )
    .await?;

    let body_text = if status >= 400 {
        fallback_http_error_body(status, &resp_request_id, &raw_body_text)
    } else {
        raw_body_text
    };

    manager.require_epoch(epoch)?;

    Ok(V2UploadPresignedPutOutput {
        status,
        request_id: resp_request_id,
        body_text,
        byte_size: total_size,
    })
}

pub async fn download_attachment_core(
    manager: &Arc<V2SessionManager>,
    input: V2DownloadAttachmentInput,
    chunk_idle_timeout: Duration,
) -> Result<V2DownloadAttachmentOutput, String> {
    let transfer_id = input
        .transfer_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("dl_{}", uuid::Uuid::new_v4()));
    // 提前至首个 await 之前注册传输句柄并消费可能先到达的预取消标记
    let mut transfer_cancel_rx = manager.register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistryGuard::new(manager, transfer_id);
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 下载已取消".into());
    }

    let epoch = input.session_epoch;
    let binding = manager.get_binding_for_epoch(epoch).await?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 下载已取消".into());
    }

    // 先检查本地附件索引是否已存在、物理文件严格位于当前账号 attachments/ 内且字节在有效区间
    if let Some(meta) = storage::get_attachment_meta_db(&binding.db, &input.attachment_id).await? {
        if *transfer_cancel_rx.borrow() {
            return Err("TRANSFER_CANCELLED: 下载已取消".into());
        }
        if let Some(rel) = meta.local_path_or_key.as_ref() {
            let abs = binding.paths.root.join(rel);
            if let Ok(canonical) = validate_path_within_dir(&abs, &binding.paths.attachments_dir) {
                let file_len = std::fs::metadata(&canonical).map(|m| m.len()).unwrap_or(0);
                if (MIN_ATTACHMENT_BYTES..=MAX_ATTACHMENT_BYTES).contains(&file_len) {
                    return Ok(V2DownloadAttachmentOutput {
                        status: 200,
                        request_id: "local-cache".to_string(),
                        local_path: Some(canonical.to_string_lossy().to_string()),
                        rel_path: Some(rel.clone()),
                        byte_size: file_len,
                        error_body: None,
                    });
                }
            }
        }
    }

    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 下载已取消".into());
    }

    let request_id = uuid::Uuid::new_v4().to_string();
    let client = manager.no_redirect_streaming_client();
    let mut req = client
        .get(&input.url)
        .header("X-Request-Id", &request_id)
        .header("Cache-Control", "no-store");
    if let Some(token) = binding.access_token.as_ref() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    let mut cancel_rx = manager.subscribe_epoch_cancel();
    let mut response = tokio::select! {
        biased;
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
        }
        _ = V2SessionManager::wait_transfer_cancelled(&mut transfer_cancel_rx) => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
            }
            return Err("TRANSFER_CANCELLED: 下载已取消".into());
        }
        res = tokio::time::timeout(chunk_idle_timeout, req.send()) => {
            match res {
                Ok(Ok(resp)) => resp,
                Ok(Err(e)) => return Err(format!("DOWNLOAD_NETWORK_ERROR: {e}")),
                Err(_) => return Err("DOWNLOAD_IDLE_TIMEOUT: 连接/等待响应头超时".into()),
            }
        }
    };

    manager.require_epoch(epoch)?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 下载已取消".into());
    }

    let mut resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or(request_id);

    // #624 MF-4: 首跳返回 3xx（如 302 预签名 OSS URL）时手动执行第二跳裸 GET，严禁转发 Authorization/Cookie/X-CSRF-Token/X-Request-Id
    if response.status().is_redirection() {
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "DOWNLOAD_REDIRECT_ERROR: 重定向响应缺少 Location 头".to_string())?;
        let base_url = reqwest::Url::parse(&input.url)
            .map_err(|e| format!("DOWNLOAD_REDIRECT_ERROR: 无效请求 URL: {e}"))?;
        let redirect_url = base_url
            .join(location)
            .map_err(|e| format!("DOWNLOAD_REDIRECT_ERROR: 无效重定向 Location: {e}"))?;
        let second_req = client.get(redirect_url);
        response = tokio::select! {
            biased;
            _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
                return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
            }
            _ = V2SessionManager::wait_transfer_cancelled(&mut transfer_cancel_rx) => {
                if manager.current_epoch() != epoch {
                    return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
                }
                return Err("TRANSFER_CANCELLED: 下载已取消".into());
            }
            res = tokio::time::timeout(chunk_idle_timeout, second_req.send()) => {
                match res {
                    Ok(Ok(resp)) => resp,
                    Ok(Err(e)) => return Err(format!("DOWNLOAD_NETWORK_ERROR: {e}")),
                    Err(_) => return Err("DOWNLOAD_IDLE_TIMEOUT: 连接/等待响应头超时".into()),
                }
            }
        };
        manager.require_epoch(epoch)?;
        if *transfer_cancel_rx.borrow() {
            return Err("TRANSFER_CANCELLED: 下载已取消".into());
        }
        if let Some(second_req_id) = response
            .headers()
            .get("x-request-id")
            .and_then(|v| v.to_str().ok())
        {
            resp_request_id = second_req_id.to_string();
        }
    }

    let status = response.status().as_u16();

    if status != 200 {
        let raw_error_body = read_bounded_response_text(
            response,
            manager,
            epoch,
            &mut cancel_rx,
            &mut transfer_cancel_rx,
            chunk_idle_timeout,
            MAX_ERROR_BODY_BYTES,
            "DOWNLOAD_IDLE_TIMEOUT",
            "DOWNLOAD_BODY_ERROR",
        )
        .await?;
        manager.require_epoch(epoch)?;
        if *transfer_cancel_rx.borrow() {
            return Err("TRANSFER_CANCELLED: 下载已取消".into());
        }
        return Ok(V2DownloadAttachmentOutput {
            status,
            request_id: resp_request_id.clone(),
            local_path: None,
            rel_path: None,
            byte_size: 0,
            error_body: Some(fallback_http_error_body(
                status,
                &resp_request_id,
                &raw_error_body,
            )),
        });
    }

    if let Some(content_len) = response.content_length() {
        if content_len < MIN_ATTACHMENT_BYTES {
            return Err("DOWNLOAD_EMPTY: 服务端返回空附件 (0 B)".into());
        }
        if content_len > MAX_ATTACHMENT_BYTES {
            return Err(format!(
                "DOWNLOAD_TOO_LARGE: Content-Length={content_len} 超出 50 MiB 上限"
            ));
        }
    }

    binding.paths.ensure_dirs()?;
    let safe_display_name = sanitize_display_filename(&input.file_name);
    let ext = sanitize_filename_ext(&safe_display_name);
    let safe_id = sanitize_attachment_id(&input.attachment_id);
    let final_filename = format!("{safe_id}.{ext}");
    let rel_path = format!("attachments/{final_filename}");
    let final_path = binding.paths.attachments_dir.join(&final_filename);
    let tmp_path = binding
        .paths
        .tmp_dir
        .join(format!("dl_{}.part", uuid::Uuid::new_v4()));

    // RAII 守卫：在 rename 落盘前任何错误、取消或 task abort 均保证自动删除 .part
    let mut part_guard = TempPartGuard::new(tmp_path.clone(), binding.paths.tmp_dir.clone());
    let mut tmp_file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("创建临时下载文件失败: {e}"))?;
    let mut byte_stream = response.bytes_stream();
    let mut total_bytes: u64 = 0;

    let stream_result: Result<(), String> = async {
        loop {
            let next_chunk = tokio::select! {
                biased;
                _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
                    return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
                }
                _ = V2SessionManager::wait_transfer_cancelled(&mut transfer_cancel_rx) => {
                    if manager.current_epoch() != epoch {
                        return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
                    }
                    return Err("TRANSFER_CANCELLED: 下载已取消".into());
                }
                res = tokio::time::timeout(chunk_idle_timeout, byte_stream.next()) => {
                    match res {
                        Ok(item) => item,
                        Err(_) => return Err("DOWNLOAD_IDLE_TIMEOUT: 流式下载分块超时".into()),
                    }
                }
            };

            let Some(chunk_res) = next_chunk else {
                break;
            };
            if manager.current_epoch() != epoch {
                return Err(format!(
                    "SESSION_EPOCH_STALE: download aborted epoch={epoch}"
                ));
            }
            if *transfer_cancel_rx.borrow() {
                return Err("TRANSFER_CANCELLED: 下载已取消".into());
            }
            let chunk = chunk_res.map_err(|e| format!("读取下载流失败: {e}"))?;
            total_bytes = total_bytes.saturating_add(chunk.len() as u64);
            if total_bytes > MAX_ATTACHMENT_BYTES {
                return Err("DOWNLOAD_TOO_LARGE: 附件大小超出 50 MiB 上限".into());
            }
            tmp_file
                .write_all(&chunk)
                .await
                .map_err(|e| format!("写入下载临时文件失败: {e}"))?;
        }
        tmp_file
            .flush()
            .await
            .map_err(|e| format!("刷新下载文件失败: {e}"))?;
        if total_bytes < MIN_ATTACHMENT_BYTES {
            return Err("DOWNLOAD_EMPTY: 附件内容为空 (0 B)".into());
        }
        Ok(())
    }
    .await;

    drop(tmp_file);
    stream_result?;
    manager.require_epoch(epoch)?;
    if *transfer_cancel_rx.borrow() {
        return Err("TRANSFER_CANCELLED: 下载已取消".into());
    }

    if let Ok(meta) = std::fs::symlink_metadata(&final_path) {
        if meta.file_type().is_symlink() {
            return Err("PATH_SYMLINK_REJECTED: 目标附件路径存在不可信符号链接".into());
        }
        let _ = tokio::fs::remove_file(&final_path).await;
    }

    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .map_err(|e| format!("落盘附件失败: {e}"))?;
    part_guard.disarm();

    manager.require_epoch(epoch)?;

    storage::upsert_attachment_meta_db(
        &binding.db,
        &V2AttachmentRecord {
            attachment_id: input.attachment_id,
            room_id: input.room_id,
            file_name: safe_display_name,
            content_type: input.content_type,
            byte_size: total_bytes as i64,
            sha256: None,
            local_path_or_key: Some(rel_path.clone()),
            cached_locally: true,
            expires_at: input.expires_at,
            downloaded_at: chrono::Utc::now().timestamp_millis(),
        },
    )
    .await?;

    Ok(V2DownloadAttachmentOutput {
        status: 200,
        request_id: resp_request_id,
        local_path: Some(final_path.to_string_lossy().to_string()),
        rel_path: Some(rel_path),
        byte_size: total_bytes,
        error_body: None,
    })
}

/// 零整文件读入内存的流式 multipart 上传（#624 仅保留用于 <=2 MiB 头像），
/// 适配分块空闲超时与切号实时取消。
#[tauri::command]
pub async fn v2_upload_multipart(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    input: V2UploadMultipartInput,
) -> Result<V2UploadMultipartOutput, String> {
    let app_clone = app_handle.clone();
    let on_progress: Arc<dyn Fn(V2UploadProgressPayload) + Send + Sync> =
        Arc::new(move |payload| {
            let _ = app_clone.emit(V2_UPLOAD_PROGRESS_EVENT, payload);
        });
    upload_multipart_core(
        &state.v2_session,
        input,
        DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT,
        Some(on_progress),
    )
    .await
}

/// 无 Authorization / Cookie 的流式 Presigned PUT 上传命令（#624 直传 OSS 暂存区）。
#[tauri::command]
pub async fn v2_upload_presigned_put(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    input: V2UploadPresignedPutInput,
) -> Result<V2UploadPresignedPutOutput, String> {
    let app_clone = app_handle.clone();
    let on_progress: Arc<dyn Fn(V2UploadProgressPayload) + Send + Sync> =
        Arc::new(move |payload| {
            let _ = app_clone.emit(V2_UPLOAD_PROGRESS_EVENT, payload);
        });
    upload_presigned_put_core(
        &state.v2_session,
        input,
        DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT,
        Some(on_progress),
    )
    .await
}

/// 下载受保护附件并落盘至当前账号隔离目录 `attachments/`，写入 `v2_attachments_local`；
/// 适配分块空闲超时、切号立即中止并清理 `.part`，72h 过期后离线直接命中本地文件。
#[tauri::command]
pub async fn v2_download_attachment(
    state: State<'_, crate::AppData>,
    input: V2DownloadAttachmentInput,
) -> Result<V2DownloadAttachmentOutput, String> {
    download_attachment_core(&state.v2_session, input, DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT).await
}

/// 为 Android content:// URI 拷贝或临时上传分配账号隔离暂存文件路径
#[tauri::command]
pub async fn v2_prepare_tmp_file_path(
    state: State<'_, crate::AppData>,
    file_name: String,
    session_epoch: u64,
) -> Result<String, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    binding.paths.ensure_dirs()?;
    let ext = sanitize_filename_ext(&file_name);
    let tmp_path = binding
        .paths
        .tmp_dir
        .join(format!("up_{}.{ext}.part", uuid::Uuid::new_v4()));
    Ok(tmp_path.to_string_lossy().to_string())
}

/// 严格校验目标文件为当前账号 `tmp/` 目录内的真实常规文件后执行清理，
/// 拒绝主库文件、`..`、目录外路径及任何符号链接/重解析点。
#[tauri::command]
pub async fn v2_cleanup_tmp_file(
    state: State<'_, crate::AppData>,
    tmp_path: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    let target = PathBuf::from(&tmp_path);
    safe_remove_temp_file(&target, &binding.paths.tmp_dir)
}

fn is_temp_part_filename(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase().ends_with(".part"))
        .unwrap_or(false)
}

fn is_windows_local_drive_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'\\'
        && !path[3..].is_empty()
        && !path.contains('\0')
        && !path.contains('/')
        && !path.split('\\').any(|seg| seg == "..")
}

/// 严格校验并规范化 Windows 本机盘符路径，供受控原生离线打开使用：
/// - 仅在路径为扩展前缀的本机盘符路径 (`\\?\<ASCII-letter>:\...`) 时剥离 `\\?\`；
/// - 显式拒绝 UNC 路径 (`\\?\UNC\...`、`\\server\share`)、Win32 设备路径 (`\\.\...`)、
///   卷 GUID / 非盘符扩展路径 (`\\?\Volume{...}`、`\\?\GlobalRoot\...`) 及非本机盘符路径。
pub fn normalize_windows_local_drive_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("PATH_INVALID: 空路径或包含非法空字节".into());
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case(r"UNC\") {
            return Err("PATH_UNC_REJECTED: 拒绝打开 UNC 网络路径".into());
        }
        if is_windows_local_drive_path(rest) {
            return Ok(rest.to_string());
        }
        return Err(
            "PATH_VERBATIM_REJECTED: 拒绝非本机盘符的 Windows 扩展路径（如 Volume/GlobalRoot）"
                .into(),
        );
    }
    if raw.starts_with(r"\\.\") {
        return Err("PATH_DEVICE_REJECTED: 拒绝 Win32 设备路径".into());
    }
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return Err("PATH_UNC_REJECTED: 拒绝 UNC 网络路径".into());
    }
    if is_windows_local_drive_path(raw) {
        return Ok(raw.to_string());
    }
    Err("PATH_NON_LOCAL_DRIVE_REJECTED: 仅允许已校验的本机盘符绝对路径".into())
}

pub fn normalize_opener_path(canonical: &Path) -> Result<String, String> {
    let raw = canonical
        .to_str()
        .ok_or_else(|| "PATH_INVALID_UTF8: 本地附件路径包含无效 UTF-8 字符".to_string())?;
    #[cfg(windows)]
    {
        normalize_windows_local_drive_path(raw)
    }
    #[cfg(not(windows))]
    {
        if raw.is_empty()
            || raw.contains('\0')
            || !raw.starts_with('/')
            || raw.starts_with("//")
            || raw.split('/').any(|seg| seg == "..")
        {
            return Err("PATH_INVALID: 本地附件路径不是有效绝对路径".into());
        }
        Ok(raw.to_string())
    }
}

/// 解析并强校验当前活跃账号 `attachments/` 内的真实常规已缓存附件路径：
/// 1. 校验活跃会话与 `session_epoch` 严格一致；
/// 2. 查当前账号 SQLite `v2_attachments_local` 确认存在已缓存记录；
/// 3. 拒绝绝对路径、`..`、`.part` 临时文件、目录、符号链接/重解析点及目录越界；
/// 4. canonicalize 后严格校验 `canonical_file.starts_with(&canonical_attachments_root)`。
pub async fn resolve_verified_local_attachment_canonical_path(
    manager: &Arc<V2SessionManager>,
    attachment_id: &str,
    session_epoch: u64,
) -> Result<PathBuf, String> {
    let binding = manager.get_binding_for_epoch(session_epoch).await?;
    let meta = storage::get_attachment_meta_db(&binding.db, attachment_id)
        .await?
        .ok_or_else(|| "ATTACHMENT_NOT_FOUND: 本地不存在该附件索引".to_string())?;
    if !meta.cached_locally {
        return Err("ATTACHMENT_NOT_CACHED: 附件尚未缓存到本地".to_string());
    }
    let rel = meta
        .local_path_or_key
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "ATTACHMENT_NOT_CACHED: 附件尚未下载到本地".to_string())?;
    let rel_path = Path::new(&rel);
    if rel_path.is_absolute()
        || rel.starts_with(r"\\")
        || rel.starts_with("//")
        || rel_path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("PATH_OUT_OF_BOUNDS: 附件索引路径非法".to_string());
    }
    let abs = binding.paths.root.join(rel_path);
    if is_temp_part_filename(&abs) {
        return Err("PATH_TEMP_PART_REJECTED: 拒绝访问未完成的 .part 临时文件".to_string());
    }
    let canonical = validate_path_within_dir(&abs, &binding.paths.attachments_dir)?;
    if is_temp_part_filename(&canonical) {
        return Err("PATH_TEMP_PART_REJECTED: 拒绝访问未完成的 .part 临时文件".to_string());
    }
    Ok(canonical)
}

/// 解析、强校验并规范化供受控原生离线打开使用的本地附件路径。
pub async fn resolve_local_attachment_opener_path(
    manager: &Arc<V2SessionManager>,
    attachment_id: &str,
    session_epoch: u64,
) -> Result<String, String> {
    let canonical =
        resolve_verified_local_attachment_canonical_path(manager, attachment_id, session_epoch)
            .await?;
    normalize_opener_path(&canonical)
}

/// 解析并强校验当前账号 `attachments/` 内真实常规附件路径，供本地预览/调用方只读解析。
#[tauri::command]
pub async fn v2_resolve_local_attachment_path(
    state: State<'_, crate::AppData>,
    attachment_id: String,
    session_epoch: u64,
) -> Result<String, String> {
    let canonical = resolve_verified_local_attachment_canonical_path(
        &state.v2_session,
        &attachment_id,
        session_epoch,
    )
    .await?;
    Ok(canonical.to_string_lossy().to_string())
}

/// 受控原生离线打开当前活跃账号的已缓存本地附件：
/// - 绝不接受 WebView 传入的任意文件系统路径，仅接受 `(attachment_id, session_epoch)`；
/// - 严格执行活跃会话、session_epoch、SQLite 附件索引、账号 `attachments/` canonical containment、
///   常规文件及 Windows 本机盘符路径规范化校验后，直接调用 Rust 侧 `OpenerExt::open_path` 打开（不放宽 WebView ACL）。
#[tauri::command]
pub async fn v2_open_local_attachment(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    attachment_id: String,
    session_epoch: u64,
) -> Result<(), String> {
    let normalized_path =
        resolve_local_attachment_opener_path(&state.v2_session, &attachment_id, session_epoch)
            .await?;
    state.v2_session.require_epoch(session_epoch)?;
    let app_for_open = app_handle.clone();
    tokio::task::spawn_blocking(move || {
        app_for_open
            .opener()
            .open_path(normalized_path, None::<&str>)
            .map_err(|e| format!("ATTACHMENT_OPEN_FAILED: 打开本地附件失败: {e}"))
    })
    .await
    .map_err(|e| format!("ATTACHMENT_OPEN_FAILED: 打开任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn v2_cancel_transfer(
    state: State<'_, crate::AppData>,
    transfer_id: String,
) -> Result<bool, String> {
    Ok(state.v2_session.cancel_transfer(&transfer_id))
}

#[tauri::command]
pub async fn v2_get_account_paths(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<AccountPaths, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    Ok(binding.paths)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn unique_temp_root(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn streaming_download_supports_slow_chunks_and_aborts_immediately_on_epoch_switch() {
        let root = unique_temp_root("hula_v2_file_dl");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";

        // 1) 慢速分块下载：总耗时 > chunk_idle_timeout（模拟 50 MiB 慢速链路），每块间隔 < idle_timeout，必须成功落盘
        let listener_ok = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_ok = listener_ok.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener_ok.accept().await.unwrap();
            let mut req_buf = [0_u8; 1024];
            let _ = sock.read(&mut req_buf).await;
            let body_chunk = vec![b'A'; 32 * 1024];
            let total_len = body_chunk.len() * 4;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {total_len}\r\nConnection: close\r\n\r\n"
            );
            let _ = sock.write_all(header.as_bytes()).await;
            for _ in 0..4 {
                let _ = sock.write_all(&body_chunk).await;
                let _ = sock.flush().await;
                tokio::time::sleep(Duration::from_millis(90)).await;
            }
        });

        let snap1 = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_dl_1",
                "sess_1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();
        // 单块超时 250ms，总耗时 ~360ms (>250ms)，验证不会被整体超时误杀
        let out = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr_ok}/slow.bin"),
                attachment_id: "att_slow_1".into(),
                room_id: "room_1".into(),
                file_name: "slow.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: None,
                session_epoch: snap1.session_epoch,
            },
            Duration::from_millis(250),
        )
        .await
        .unwrap();
        assert_eq!(out.status, 200);
        assert_eq!(out.byte_size, 128 * 1024);
        assert!(PathBuf::from(out.local_path.unwrap()).is_file());

        // 2) 下载进行到一半时触发 invalidate 切号 -> 立刻中止返回 SESSION_EPOCH_STALE、清理 .part、attachments/ 无残留
        let listener_cancel = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_cancel = listener_cancel.local_addr().unwrap();
        let (first_chunk_sent_tx, first_chunk_sent_rx) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let (mut sock, _) = listener_cancel.accept().await.unwrap();
            let mut req_buf = [0_u8; 1024];
            let _ = sock.read(&mut req_buf).await;
            let header = "HTTP/1.1 200 OK\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\n";
            let _ = sock.write_all(header.as_bytes()).await;
            let _ = sock.write_all(&vec![b'B'; 16 * 1024]).await;
            let _ = sock.flush().await;
            let _ = first_chunk_sent_tx.send(());
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let binding1 = mgr
            .get_binding_for_epoch(snap1.session_epoch)
            .await
            .unwrap();
        let mgr_cancel = Arc::clone(&mgr);
        let dl_handle = tokio::spawn(async move {
            download_attachment_core(
                &mgr_cancel,
                V2DownloadAttachmentInput {
                    url: format!("http://{addr_cancel}/abort.bin"),
                    attachment_id: "att_aborted_2".into(),
                    room_id: "room_1".into(),
                    file_name: "abort.bin".into(),
                    content_type: "application/octet-stream".into(),
                    expires_at: None,
                    transfer_id: None,
                    session_epoch: snap1.session_epoch,
                },
                Duration::from_secs(5),
            )
            .await
        });

        first_chunk_sent_rx.await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        mgr.invalidate(None).await;

        let err = dl_handle.await.unwrap().unwrap_err();
        assert!(
            err.starts_with("SESSION_EPOCH_STALE"),
            "expected SESSION_EPOCH_STALE, got: {err}"
        );
        // .part 临时文件已被清理，且 att_aborted_2 未落盘到 attachments/
        let leftover_parts: Vec<_> = std::fs::read_dir(&binding1.paths.tmp_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(
            leftover_parts.is_empty(),
            "tmp dir should have no .part leftovers"
        );
        assert!(
            !binding1
                .paths
                .attachments_dir
                .join("att_aborted_2.bin")
                .exists()
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn streaming_upload_enforces_50mib_limit_and_aborts_on_epoch_switch() {
        let root = unique_temp_root("hula_v2_file_up");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";
        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_up_1",
                "sess_u1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();

        // 1) 超出 50 MiB 附件上限（稀疏文件快速验证）被立即拒绝
        let oversized_path = root.join("oversized.bin");
        {
            let f = std::fs::File::create(&oversized_path).unwrap();
            f.set_len(MAX_ATTACHMENT_BYTES + 1).unwrap();
        }
        let size_err = upload_multipart_core(
            &mgr,
            V2UploadMultipartInput {
                upload_id: "up_too_big".into(),
                url: "http://127.0.0.1:1/upload".into(),
                file_path: oversized_path.to_string_lossy().to_string(),
                file_name: "oversized.bin".into(),
                content_type: Some("application/octet-stream".into()),
                field_name: None,
                is_avatar: false,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap_err();
        assert!(size_err.starts_with("FILE_TOO_LARGE"));

        // 2) 上传等待服务端慢响应过程中切号 -> 立即中断返回 SESSION_EPOCH_STALE
        let small_path = root.join("sample.bin");
        std::fs::write(&small_path, vec![b'U'; 128 * 1024]).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (connected_tx, connected_rx) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = connected_tx.send(());
            let mut buf = [0_u8; 4096];
            let _ = sock.read(&mut buf).await;
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let mgr_up = Arc::clone(&mgr);
        let up_handle = tokio::spawn(async move {
            upload_multipart_core(
                &mgr_up,
                V2UploadMultipartInput {
                    upload_id: "up_cancel".into(),
                    url: format!("http://{addr}/upload"),
                    file_path: small_path.to_string_lossy().to_string(),
                    file_name: "sample.bin".into(),
                    content_type: Some("application/octet-stream".into()),
                    field_name: None,
                    is_avatar: false,
                    session_epoch: snap.session_epoch,
                },
                Duration::from_secs(5),
                None,
            )
            .await
        });

        connected_rx.await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        mgr.invalidate(None).await;

        let err = up_handle.await.unwrap().unwrap_err();
        assert!(
            err.starts_with("SESSION_EPOCH_STALE"),
            "expected SESSION_EPOCH_STALE, got: {err}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_display_filename_strips_separators_traversal_and_control_chars() {
        assert_eq!(sanitize_display_filename("../../etc/passwd"), "passwd");
        assert_eq!(
            sanitize_display_filename("C:\\Users\\evil\\..\\secret\r\n.pdf"),
            "secret.pdf"
        );
        assert_eq!(
            sanitize_display_filename("normal-report_01.png"),
            "normal-report_01.png"
        );
        assert_eq!(sanitize_display_filename("...\0\n\t"), "attachment.bin");
    }

    #[tokio::test]
    async fn upload_rejects_zero_bytes_and_avatar_over_2mib_and_supports_explicit_cancel() {
        let root = unique_temp_root("hula_v2_file_bounds");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";
        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_bounds_1",
                "sess_b1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();

        // 1) 0 B 文件上传必须拒绝
        let empty_path = root.join("empty.bin");
        std::fs::write(&empty_path, b"").unwrap();
        let empty_err = upload_multipart_core(
            &mgr,
            V2UploadMultipartInput {
                upload_id: "up_empty".into(),
                url: "http://127.0.0.1:1/upload".into(),
                file_path: empty_path.to_string_lossy().to_string(),
                file_name: "empty.bin".into(),
                content_type: Some("application/octet-stream".into()),
                field_name: None,
                is_avatar: false,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap_err();
        assert!(empty_err.starts_with("FILE_EMPTY"), "got: {empty_err}");

        // 2) 头像超过 2 MiB 必须拒绝
        let big_avatar = root.join("big_avatar.png");
        {
            let f = std::fs::File::create(&big_avatar).unwrap();
            f.set_len(MAX_AVATAR_BYTES + 1).unwrap();
        }
        let avatar_err = upload_multipart_core(
            &mgr,
            V2UploadMultipartInput {
                upload_id: "up_avatar_big".into(),
                url: "http://127.0.0.1:1/avatars".into(),
                file_path: big_avatar.to_string_lossy().to_string(),
                file_name: "big_avatar.png".into(),
                content_type: Some("image/png".into()),
                field_name: None,
                is_avatar: true,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            avatar_err.starts_with("FILE_TOO_LARGE"),
            "got: {avatar_err}"
        );

        // 3) 显式取消上传在途请求
        let sample_path = root.join("cancel_me.bin");
        std::fs::write(&sample_path, vec![b'X'; 64 * 1024]).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (connected_tx, connected_rx) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = connected_tx.send(());
            let mut buf = [0_u8; 4096];
            let _ = sock.read(&mut buf).await;
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let mgr_c = Arc::clone(&mgr);
        let handle = tokio::spawn(async move {
            upload_multipart_core(
                &mgr_c,
                V2UploadMultipartInput {
                    upload_id: "up_explicit_cancel".into(),
                    url: format!("http://{addr}/upload"),
                    file_path: sample_path.to_string_lossy().to_string(),
                    file_name: "../../evil\\name.bin".into(),
                    content_type: Some("application/octet-stream".into()),
                    field_name: None,
                    is_avatar: false,
                    session_epoch: snap.session_epoch,
                },
                Duration::from_secs(5),
                None,
            )
            .await
        });

        connected_rx.await.unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(mgr.cancel_transfer("up_explicit_cancel"));
        let cancel_err = handle.await.unwrap().unwrap_err();
        assert!(
            cancel_err.starts_with("TRANSFER_CANCELLED"),
            "got: {cancel_err}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn download_enforces_bounds_raii_cleanup_status_mapping_and_startup_sweep() {
        let root = unique_temp_root("hula_v2_file_dl_gates");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";

        // 预置遗留 .part 文件，验证 activate_with_root 自动清扫且不伤附件/主库
        let pre_paths = AccountPaths::from_data_root(&root, dep, "usr_dl_gate").unwrap();
        pre_paths.ensure_dirs().unwrap();
        let stale_part = pre_paths.tmp_dir.join("dl_crash_leftover.part");
        std::fs::write(&stale_part, b"crashed").unwrap();
        let existing_att = pre_paths.attachments_dir.join("att_preexisting.bin");
        std::fs::write(&existing_att, b"keep").unwrap();

        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_dl_gate",
                "sess_g1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();
        assert!(
            !stale_part.exists(),
            "startup sweep must remove stale .part"
        );
        assert!(
            existing_att.exists(),
            "startup sweep must never touch attachments/"
        );
        let binding = mgr.get_binding_for_epoch(snap.session_epoch).await.unwrap();

        // Helper: 一次性响应 HTTP 服务器
        async fn serve_once(response_bytes: Vec<u8>) -> std::net::SocketAddr {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = [0_u8; 1024];
                    let _ = sock.read(&mut req_buf).await;
                    let _ = sock.write_all(&response_bytes).await;
                    let _ = sock.flush().await;
                }
            });
            addr
        }

        // 1) Content-Length > 50 MiB 直接拒绝，不写 .part
        let over_len = MAX_ATTACHMENT_BYTES + 1;
        let addr_big = serve_once(
            format!("HTTP/1.1 200 OK\r\nContent-Length: {over_len}\r\nConnection: close\r\n\r\n")
                .into_bytes(),
        )
        .await;
        let big_err = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr_big}/too_big"),
                attachment_id: "att_too_big".into(),
                room_id: "r1".into(),
                file_name: "big.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: None,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(big_err.starts_with("DOWNLOAD_TOO_LARGE"), "got: {big_err}");

        // 2) 0 B 下载拒绝且无 .part 残留
        let addr_empty = serve_once(
            b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
        )
        .await;
        let empty_err = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr_empty}/empty"),
                attachment_id: "att_empty".into(),
                room_id: "r1".into(),
                file_name: "empty.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: None,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(empty_err.starts_with("DOWNLOAD_EMPTY"), "got: {empty_err}");

        // 3) 410 / 404 / 503 清晰区分映射（含纯文本错误体兜底）
        for (status, expected_code) in [
            (410_u16, "ATTACHMENT_EXPIRED"),
            (404_u16, "ATTACHMENT_NOT_FOUND"),
            (503_u16, "ATTACHMENT_UNAVAILABLE"),
        ] {
            let addr_err = serve_once(
                format!(
                    "HTTP/1.1 {status} Err\r\nContent-Length: 5\r\nConnection: close\r\n\r\nplain"
                )
                .into_bytes(),
            )
            .await;
            let out = download_attachment_core(
                &mgr,
                V2DownloadAttachmentInput {
                    url: format!("http://{addr_err}/err_{status}"),
                    attachment_id: format!("att_err_{status}"),
                    room_id: "r1".into(),
                    file_name: "a.png".into(),
                    content_type: "image/png".into(),
                    expires_at: None,
                    transfer_id: None,
                    session_epoch: snap.session_epoch,
                },
                Duration::from_secs(5),
            )
            .await
            .unwrap();
            assert_eq!(out.status, status);
            assert!(out.local_path.is_none());
            assert!(
                out.error_body
                    .as_deref()
                    .unwrap_or("")
                    .contains(expected_code),
                "expected {expected_code} for status {status}, got {:?}",
                out.error_body
            );
            if status == 410 {
                let body = out.error_body.as_deref().unwrap_or("");
                assert!(body.contains("附件已过期，未缓存到本地"), "got {body}");
                assert!(!body.contains("72 小时"), "got {body}");
            }
        }

        // 5) 下载进行中 Future 被直接 abort -> RAII TempPartGuard::drop 必须立即删除 .part
        let listener_drop = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_drop = listener_drop.local_addr().unwrap();
        let (sent_tx, sent_rx) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let (mut sock, _) = listener_drop.accept().await.unwrap();
            let mut req_buf = [0_u8; 1024];
            let _ = sock.read(&mut req_buf).await;
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 65536\r\nConnection: close\r\n\r\n")
                .await;
            let _ = sock.write_all(&vec![b'Z'; 4096]).await;
            let _ = sock.flush().await;
            let _ = sent_tx.send(());
            tokio::time::sleep(Duration::from_secs(10)).await;
        });
        let mgr_drop = Arc::clone(&mgr);
        let drop_handle = tokio::spawn(async move {
            download_attachment_core(
                &mgr_drop,
                V2DownloadAttachmentInput {
                    url: format!("http://{addr_drop}/drop.bin"),
                    attachment_id: "att_drop".into(),
                    room_id: "r1".into(),
                    file_name: "drop.bin".into(),
                    content_type: "application/octet-stream".into(),
                    expires_at: None,
                    transfer_id: Some("dl_drop_1".into()),
                    session_epoch: snap.session_epoch,
                },
                Duration::from_secs(5),
            )
            .await
        });
        sent_rx.await.unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        drop_handle.abort();
        let _ = drop_handle.await;

        let leftovers: Vec<_> = std::fs::read_dir(&binding.paths.tmp_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(
            leftovers.is_empty(),
            "tmp/ must have zero .part leftovers after all failure/abort paths, found: {leftovers:?}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn pre_cancel_before_register_aborts_upload_and_download_without_network_or_part_files() {
        let root = unique_temp_root("hula_v2_file_precancel");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";
        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_precancel",
                "sess_pc1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();
        let binding = mgr.get_binding_for_epoch(snap.session_epoch).await.unwrap();

        let accept_count = Arc::new(AtomicU64::new(0));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accept_clone = Arc::clone(&accept_count);
        let server_task = tokio::spawn(async move {
            while let Ok((_sock, _)) = listener.accept().await {
                accept_clone.fetch_add(1, Ordering::SeqCst);
            }
        });

        // 1) cancel_transfer 早于 download_attachment_core 到达 -> 零网络 I/O、零 .part 残留
        assert!(mgr.cancel_transfer("pre_dl_1"));
        let dl_err = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr}/never_called"),
                attachment_id: "att_pre_dl".into(),
                room_id: "r1".into(),
                file_name: "a.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: Some("pre_dl_1".into()),
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(
            dl_err.starts_with("TRANSFER_CANCELLED"),
            "expected TRANSFER_CANCELLED, got: {dl_err}"
        );

        // 2) cancel_transfer 早于 upload_multipart_core 到达 -> 零网络 I/O
        let up_file = root.join("up.bin");
        std::fs::write(&up_file, b"hello").unwrap();
        assert!(mgr.cancel_transfer("pre_up_1"));
        let up_err = upload_multipart_core(
            &mgr,
            V2UploadMultipartInput {
                upload_id: "pre_up_1".into(),
                url: format!("http://{addr}/never_called"),
                file_path: up_file.to_string_lossy().to_string(),
                file_name: "up.bin".into(),
                content_type: Some("application/octet-stream".into()),
                field_name: None,
                is_avatar: false,
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap_err();
        assert!(
            up_err.starts_with("TRANSFER_CANCELLED"),
            "expected TRANSFER_CANCELLED, got: {up_err}"
        );

        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(
            accept_count.load(Ordering::SeqCst),
            0,
            "pre-canceled transfers must perform zero network I/O"
        );
        let leftovers: Vec<_> = std::fs::read_dir(&binding.paths.tmp_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(leftovers.is_empty(), "tmp/ must contain zero .part files");

        server_task.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn stalled_http_error_body_aborts_on_cancel_epoch_switch_and_timeout() {
        let root = unique_temp_root("hula_v2_file_errbody");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";
        let snap1 = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_errbody",
                "sess_eb1",
                Some("tok".into()),
                None,
                None,
            )
            .await
            .unwrap();

        async fn spawn_stalled_error_server(
            status: u16,
        ) -> (std::net::SocketAddr, tokio::sync::oneshot::Receiver<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let (sent_tx, sent_rx) = tokio::sync::oneshot::channel::<()>();
            tokio::spawn(async move {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let mut req_buf = [0_u8; 2048];
                    let _ = sock.read(&mut req_buf).await;
                    let header = format!(
                        "HTTP/1.1 {status} Err\r\nContent-Length: 4096\r\nConnection: close\r\n\r\npartial"
                    );
                    let _ = sock.write_all(header.as_bytes()).await;
                    let _ = sock.flush().await;
                    let _ = sent_tx.send(());
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
            });
            (addr, sent_rx)
        }

        // 1) 下载 503 慢错误体：显式 cancel_transfer 立即中止
        let (addr_503, sent_503) = spawn_stalled_error_server(503).await;
        let mgr_c = Arc::clone(&mgr);
        let h_cancel = tokio::spawn(async move {
            download_attachment_core(
                &mgr_c,
                V2DownloadAttachmentInput {
                    url: format!("http://{addr_503}/stalled_503"),
                    attachment_id: "att_s503".into(),
                    room_id: "r1".into(),
                    file_name: "a.bin".into(),
                    content_type: "application/octet-stream".into(),
                    expires_at: None,
                    transfer_id: Some("dl_stalled_503".into()),
                    session_epoch: snap1.session_epoch,
                },
                Duration::from_secs(5),
            )
            .await
        });
        sent_503.await.unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(mgr.cancel_transfer("dl_stalled_503"));
        let err_cancel = h_cancel.await.unwrap().unwrap_err();
        assert!(
            err_cancel.starts_with("TRANSFER_CANCELLED"),
            "expected TRANSFER_CANCELLED, got: {err_cancel}"
        );

        // 2) 下载 413 慢错误体：超时中止返回 DOWNLOAD_IDLE_TIMEOUT
        let (addr_413, _sent_413) = spawn_stalled_error_server(413).await;
        let err_timeout = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr_413}/stalled_413"),
                attachment_id: "att_s413".into(),
                room_id: "r1".into(),
                file_name: "a.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: Some("dl_stalled_413".into()),
                session_epoch: snap1.session_epoch,
            },
            Duration::from_millis(120),
        )
        .await
        .unwrap_err();
        assert!(
            err_timeout.starts_with("DOWNLOAD_IDLE_TIMEOUT"),
            "expected DOWNLOAD_IDLE_TIMEOUT, got: {err_timeout}"
        );

        // 3) 下载 410 慢错误体：切号 invalidate 立即中止返回 SESSION_EPOCH_STALE
        let (addr_410, sent_410) = spawn_stalled_error_server(410).await;
        let mgr_e = Arc::clone(&mgr);
        let h_epoch = tokio::spawn(async move {
            download_attachment_core(
                &mgr_e,
                V2DownloadAttachmentInput {
                    url: format!("http://{addr_410}/stalled_410"),
                    attachment_id: "att_s410".into(),
                    room_id: "r1".into(),
                    file_name: "a.bin".into(),
                    content_type: "application/octet-stream".into(),
                    expires_at: None,
                    transfer_id: Some("dl_stalled_410".into()),
                    session_epoch: snap1.session_epoch,
                },
                Duration::from_secs(5),
            )
            .await
        });
        sent_410.await.unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        mgr.invalidate(None).await;
        let err_epoch = h_epoch.await.unwrap().unwrap_err();
        assert!(
            err_epoch.starts_with("SESSION_EPOCH_STALE"),
            "expected SESSION_EPOCH_STALE, got: {err_epoch}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn normalize_windows_local_drive_path_accepts_local_drives_and_rejects_unc_device_volume_paths()
    {
        // 合法本机盘符扩展前缀与标准本机盘符路径
        assert_eq!(
            normalize_windows_local_drive_path(
                r"\\?\C:\Users\alice\AppData\Roaming\HuLa\aichat_v2\accounts\dep_usr\attachments\att_1.pdf"
            )
            .unwrap(),
            r"C:\Users\alice\AppData\Roaming\HuLa\aichat_v2\accounts\dep_usr\attachments\att_1.pdf"
        );
        assert_eq!(
            normalize_windows_local_drive_path(
                r"\\?\D:\temp\hula-v2-isolated\accounts\dep_usr\attachments\doc..v2.txt"
            )
            .unwrap(),
            r"D:\temp\hula-v2-isolated\accounts\dep_usr\attachments\doc..v2.txt"
        );
        assert_eq!(
            normalize_windows_local_drive_path(r"\\?\c:\data\pixel.png").unwrap(),
            r"c:\data\pixel.png"
        );
        assert_eq!(
            normalize_windows_local_drive_path(r"C:\Users\alice\attachments\att_1.txt").unwrap(),
            r"C:\Users\alice\attachments\att_1.txt"
        );

        // 显式拒绝 UNC 路径
        for unc in [
            r"\\?\UNC\server\share\file.txt",
            r"\\?\unc\192.168.8.99\share\secret.txt",
            r"\\server\share\file.txt",
            "//server/share/file.txt",
        ] {
            let err = normalize_windows_local_drive_path(unc).unwrap_err();
            assert!(
                err.starts_with("PATH_UNC_REJECTED"),
                "expected PATH_UNC_REJECTED for {unc}, got: {err}"
            );
        }

        // 显式拒绝 Win32 设备路径
        for device in [r"\\.\PhysicalDrive0", r"\\.\C:\Windows\win.ini"] {
            let err = normalize_windows_local_drive_path(device).unwrap_err();
            assert!(
                err.starts_with("PATH_DEVICE_REJECTED"),
                "expected PATH_DEVICE_REJECTED for {device}, got: {err}"
            );
        }

        // 显式拒绝 Volume GUID / GlobalRoot / 非本机盘符扩展路径
        for verbatim in [
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\file.txt",
            r"\\?\GlobalRoot\Device\HarddiskVolume1\file.txt",
            r"\\?\UNC",
            r"\\?\C:\",
            r"\\?\C:\foo\..\bar.txt",
        ] {
            let err = normalize_windows_local_drive_path(verbatim).unwrap_err();
            assert!(
                err.starts_with("PATH_VERBATIM_REJECTED"),
                "expected PATH_VERBATIM_REJECTED for {verbatim}, got: {err}"
            );
        }

        // 显式拒绝非本机盘符、空串、含空字节或相对路径
        for bad in [
            "",
            "C:\\",
            r"attachments\att_1.txt",
            "/tmp/att_1.txt",
            "C:\\dir\\bad\0.txt",
        ] {
            assert!(
                normalize_windows_local_drive_path(bad).is_err(),
                "expected Err for {bad:?}"
            );
        }
    }

    #[tokio::test]
    async fn resolve_local_attachment_opener_path_enforces_session_containment_and_security_gates()
    {
        let base_tmp = unique_temp_root("hula_v2_open_sec");
        let default_root = base_tmp.join("default_app_data").join("aichat_v2");
        let isolated_root = base_tmp.join("isolated_hula_v2_data_dir");
        std::fs::create_dir_all(&default_root).unwrap();
        std::fs::create_dir_all(&isolated_root).unwrap();

        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:15400/api/v2";

        // 1) 无活跃会话 -> 拒绝 SESSION_EPOCH_STALE
        let no_sess_err = resolve_local_attachment_opener_path(&mgr, "att_ok", 0)
            .await
            .unwrap_err();
        assert!(
            no_sess_err.starts_with("SESSION_EPOCH_STALE"),
            "got: {no_sess_err}"
        );

        // 2) 默认 app_data_dir/aichat_v2 与隔离 HULA_V2_DATA_DIR 均正常解析并规范化
        for (idx, data_root) in [&default_root, &isolated_root].iter().enumerate() {
            let account_id = format!("usr_open_{idx}");
            let snap = mgr
                .activate_with_root(
                    data_root,
                    dep,
                    &account_id,
                    &format!("sess_{idx}"),
                    Some("tok".into()),
                    None,
                    None,
                )
                .await
                .unwrap();
            let binding = mgr.get_binding_for_epoch(snap.session_epoch).await.unwrap();
            let att_file = binding.paths.attachments_dir.join("att_ok.txt");
            std::fs::write(&att_file, format!("payload-{idx}")).unwrap();
            storage::upsert_attachment_meta_db(
                &binding.db,
                &V2AttachmentRecord {
                    attachment_id: "att_ok".into(),
                    room_id: "room_1".into(),
                    file_name: "notes.txt".into(),
                    content_type: "text/plain".into(),
                    byte_size: 9,
                    sha256: None,
                    local_path_or_key: Some("attachments/att_ok.txt".into()),
                    cached_locally: true,
                    expires_at: None,
                    downloaded_at: 1,
                },
            )
            .await
            .unwrap();

            let opened = resolve_local_attachment_opener_path(&mgr, "att_ok", snap.session_epoch)
                .await
                .unwrap();
            assert_eq!(
                std::fs::read_to_string(&opened).unwrap(),
                format!("payload-{idx}")
            );
            #[cfg(windows)]
            {
                assert!(
                    !opened.starts_with(r"\\?\"),
                    "verbatim prefix must be stripped on Windows: {opened}"
                );
                assert!(
                    is_windows_local_drive_path(&opened),
                    "opened path must be a verified local drive path: {opened}"
                );
            }
        }

        // 3) 负向安全用例（基于当前激活的 isolated_root 账号）
        let snap_a = mgr
            .activate_with_root(
                &isolated_root,
                dep,
                "usr_sec_a",
                "sess_sec_a",
                Some("tok_a".into()),
                None,
                None,
            )
            .await
            .unwrap();
        let binding_a = mgr
            .get_binding_for_epoch(snap_a.session_epoch)
            .await
            .unwrap();

        // 准备另一账号 B 的真实文件用于越界/跨账号测试
        let paths_b = AccountPaths::from_data_root(&isolated_root, dep, "usr_sec_b").unwrap();
        paths_b.ensure_dirs().unwrap();
        let other_acc_file = paths_b.attachments_dir.join("secret_b.txt");
        std::fs::write(&other_acc_file, b"account-b-secret").unwrap();

        // 3a) 错误/过期 session_epoch -> 拒绝
        let stale_err =
            resolve_local_attachment_opener_path(&mgr, "att_ok", snap_a.session_epoch + 1)
                .await
                .unwrap_err();
        assert!(
            stale_err.starts_with("SESSION_EPOCH_STALE"),
            "got: {stale_err}"
        );

        // 3b) 未知 attachment_id -> 拒绝
        let missing_err =
            resolve_local_attachment_opener_path(&mgr, "att_unknown", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            missing_err.starts_with("ATTACHMENT_NOT_FOUND"),
            "got: {missing_err}"
        );

        // 3c) 未缓存记录 (local_path_or_key=None) 与物理文件缺失 -> 拒绝
        storage::upsert_attachment_meta_db(
            &binding_a.db,
            &V2AttachmentRecord {
                attachment_id: "att_uncached_none".into(),
                room_id: "r1".into(),
                file_name: "u.txt".into(),
                content_type: "text/plain".into(),
                byte_size: 4,
                sha256: None,
                local_path_or_key: None,
                cached_locally: false,
                expires_at: None,
                downloaded_at: 1,
            },
        )
        .await
        .unwrap();
        let uncached_err =
            resolve_local_attachment_opener_path(&mgr, "att_uncached_none", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            uncached_err.starts_with("ATTACHMENT_NOT_CACHED"),
            "got: {uncached_err}"
        );

        storage::upsert_attachment_meta_db(
            &binding_a.db,
            &V2AttachmentRecord {
                attachment_id: "att_missing_disk".into(),
                room_id: "r1".into(),
                file_name: "gone.txt".into(),
                content_type: "text/plain".into(),
                byte_size: 4,
                sha256: None,
                local_path_or_key: Some("attachments/does_not_exist.txt".into()),
                cached_locally: true,
                expires_at: None,
                downloaded_at: 1,
            },
        )
        .await
        .unwrap();
        let missing_disk_err =
            resolve_local_attachment_opener_path(&mgr, "att_missing_disk", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            missing_disk_err.starts_with("PATH_NOT_FOUND"),
            "got: {missing_disk_err}"
        );

        // 3d) 路径穿越 (..) 指向主库 -> 拒绝
        storage::upsert_attachment_meta_db(
            &binding_a.db,
            &V2AttachmentRecord {
                attachment_id: "att_traversal".into(),
                room_id: "r1".into(),
                file_name: "evil.txt".into(),
                content_type: "text/plain".into(),
                byte_size: 4,
                sha256: None,
                local_path_or_key: Some("attachments/../aichat_v2.sqlite".into()),
                cached_locally: true,
                expires_at: None,
                downloaded_at: 1,
            },
        )
        .await
        .unwrap();
        let trav_err =
            resolve_local_attachment_opener_path(&mgr, "att_traversal", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            trav_err.starts_with("PATH_OUT_OF_BOUNDS"),
            "got: {trav_err}"
        );

        // 3e) 跨账号绝对路径 -> 拒绝
        storage::upsert_attachment_meta_db(
            &binding_a.db,
            &V2AttachmentRecord {
                attachment_id: "att_other_account".into(),
                room_id: "r1".into(),
                file_name: "secret_b.txt".into(),
                content_type: "text/plain".into(),
                byte_size: 16,
                sha256: None,
                local_path_or_key: Some(other_acc_file.to_string_lossy().to_string()),
                cached_locally: true,
                expires_at: None,
                downloaded_at: 1,
            },
        )
        .await
        .unwrap();
        let other_err =
            resolve_local_attachment_opener_path(&mgr, "att_other_account", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            other_err.starts_with("PATH_OUT_OF_BOUNDS"),
            "got: {other_err}"
        );

        // 3f) .part 临时文件（tmp/ 与 attachments/ 内均拒绝）
        let tmp_part = binding_a.paths.tmp_dir.join("dl_1.part");
        std::fs::write(&tmp_part, b"half").unwrap();
        let att_part = binding_a.paths.attachments_dir.join("att_half.part");
        std::fs::write(&att_part, b"half").unwrap();
        for (id, rel) in [
            ("att_tmp_part", "tmp/dl_1.part"),
            ("att_in_att_part", "attachments/att_half.part"),
        ] {
            storage::upsert_attachment_meta_db(
                &binding_a.db,
                &V2AttachmentRecord {
                    attachment_id: id.into(),
                    room_id: "r1".into(),
                    file_name: "half.part".into(),
                    content_type: "application/octet-stream".into(),
                    byte_size: 4,
                    sha256: None,
                    local_path_or_key: Some(rel.into()),
                    cached_locally: true,
                    expires_at: None,
                    downloaded_at: 1,
                },
            )
            .await
            .unwrap();
            let part_err = resolve_local_attachment_opener_path(&mgr, id, snap_a.session_epoch)
                .await
                .unwrap_err();
            assert!(
                part_err.starts_with("PATH_TEMP_PART_REJECTED"),
                "expected PATH_TEMP_PART_REJECTED for {id}, got: {part_err}"
            );
        }

        // 3g) 非常规文件（attachments/ 下目录）-> 拒绝
        let subdir = binding_a.paths.attachments_dir.join("nested_dir");
        std::fs::create_dir_all(&subdir).unwrap();
        storage::upsert_attachment_meta_db(
            &binding_a.db,
            &V2AttachmentRecord {
                attachment_id: "att_dir".into(),
                room_id: "r1".into(),
                file_name: "nested_dir".into(),
                content_type: "application/octet-stream".into(),
                byte_size: 1,
                sha256: None,
                local_path_or_key: Some("attachments/nested_dir".into()),
                cached_locally: true,
                expires_at: None,
                downloaded_at: 1,
            },
        )
        .await
        .unwrap();
        let dir_err = resolve_local_attachment_opener_path(&mgr, "att_dir", snap_a.session_epoch)
            .await
            .unwrap_err();
        assert!(
            dir_err.starts_with("PATH_NOT_REGULAR_FILE"),
            "got: {dir_err}"
        );

        // 3h) attachments/ 内符号链接逃逸到账号外文件 -> 拒绝
        let link_in_att = binding_a.paths.attachments_dir.join("escape_link.txt");
        #[cfg(windows)]
        let symlink_res = std::os::windows::fs::symlink_file(&other_acc_file, &link_in_att);
        #[cfg(unix)]
        let symlink_res = std::os::unix::fs::symlink(&other_acc_file, &link_in_att);
        if symlink_res.is_ok() {
            storage::upsert_attachment_meta_db(
                &binding_a.db,
                &V2AttachmentRecord {
                    attachment_id: "att_symlink".into(),
                    room_id: "r1".into(),
                    file_name: "escape_link.txt".into(),
                    content_type: "text/plain".into(),
                    byte_size: 16,
                    sha256: None,
                    local_path_or_key: Some("attachments/escape_link.txt".into()),
                    cached_locally: true,
                    expires_at: None,
                    downloaded_at: 1,
                },
            )
            .await
            .unwrap();
            let link_err =
                resolve_local_attachment_opener_path(&mgr, "att_symlink", snap_a.session_epoch)
                    .await
                    .unwrap_err();
            assert!(
                link_err.starts_with("PATH_SYMLINK_REJECTED"),
                "got: {link_err}"
            );
            let _ = std::fs::remove_file(&link_in_att);
        }

        // 3i) 登出 invalidate 后原 epoch 立即失效 -> 拒绝
        mgr.invalidate(None).await;
        let post_logout_err =
            resolve_local_attachment_opener_path(&mgr, "att_ok", snap_a.session_epoch)
                .await
                .unwrap_err();
        assert!(
            post_logout_err.starts_with("SESSION_EPOCH_STALE"),
            "got: {post_logout_err}"
        );

        let _ = std::fs::remove_dir_all(&base_tmp);
    }

    #[tokio::test]
    async fn presigned_put_streams_without_authorization_and_enforces_bounds() {
        let root = unique_temp_root("hula_v2_presigned_put");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let dep = "http://127.0.0.1:8088";
        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_put_1",
                "sess_put_1",
                Some("secret_bearer_tok".into()),
                None,
                None,
            )
            .await
            .unwrap();

        // 1) 0 B 文件被拒
        let empty_path = root.join("empty.bin");
        std::fs::write(&empty_path, b"").unwrap();
        let empty_err = upload_presigned_put_core(
            &mgr,
            V2UploadPresignedPutInput {
                upload_id: "put_empty".into(),
                upload_url: "http://127.0.0.1:1/staging/att_1".into(),
                upload_headers: std::collections::HashMap::new(),
                file_path: empty_path.to_string_lossy().to_string(),
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap_err();
        assert!(empty_err.starts_with("FILE_EMPTY"), "got: {empty_err}");

        // 2) 正常流式 PUT：携带 upload_headers（如 Content-Type / x-amz-meta），严禁携带 Authorization / Cookie / X-CSRF-Token / X-Request-Id
        let payload = b"hello-oss-staging-bytes";
        let file_path = root.join("note.txt");
        std::fs::write(&file_path, payload).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (req_tx, req_rx) = tokio::sync::oneshot::channel::<String>();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::new();
            let mut tmp = [0_u8; 2048];
            loop {
                let n = sock.read(&mut tmp).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() >= payload.len() {
                    let s = String::from_utf8_lossy(&buf);
                    if s.contains("hello-oss-staging-bytes") {
                        break;
                    }
                }
            }
            let _ = req_tx.send(String::from_utf8_lossy(&buf).into_owned());
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\nETag: \"abc123\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            let _ = sock.flush().await;
        });

        let mut headers = std::collections::HashMap::new();
        headers.insert("Content-Type".into(), "text/plain".into());
        headers.insert("x-amz-meta-test".into(), "ok".into());
        // 即使错误传入敏感头也必须被过滤
        headers.insert("Authorization".into(), "Bearer leaked".into());
        headers.insert("Cookie".into(), "sid=leaked".into());
        headers.insert("X-CSRF-Token".into(), "csrf_leaked".into());
        headers.insert("X-Request-Id".into(), "req_leaked".into());

        let progress_loaded = Arc::new(AtomicU64::new(0));
        let progress_clone = Arc::clone(&progress_loaded);
        let out = upload_presigned_put_core(
            &mgr,
            V2UploadPresignedPutInput {
                upload_id: "put_ok_1".into(),
                upload_url: format!("http://{addr}/staging/att_ok_1"),
                upload_headers: headers,
                file_path: file_path.to_string_lossy().to_string(),
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
            Some(Arc::new(move |p| {
                progress_clone.store(p.loaded, Ordering::SeqCst);
            })),
        )
        .await
        .unwrap();

        assert_eq!(out.status, 200);
        assert_eq!(out.byte_size, payload.len() as u64);
        assert_eq!(progress_loaded.load(Ordering::SeqCst), payload.len() as u64);

        let raw_req = req_rx.await.unwrap();
        let lower_req = raw_req.to_ascii_lowercase();
        assert!(raw_req.starts_with("PUT /staging/att_ok_1 HTTP/1.1"));
        assert!(lower_req.contains("content-type: text/plain"));
        assert!(lower_req.contains("x-amz-meta-test: ok"));
        assert!(!lower_req.contains("authorization:"));
        assert!(!lower_req.contains("cookie:"));
        assert!(!lower_req.contains("x-csrf-token:"));
        assert!(!lower_req.contains("x-request-id:"));
        assert!(raw_req.contains("hello-oss-staging-bytes"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn download_attachment_follows_same_origin_302_without_credentials() {
        let root = unique_temp_root("hula_v2_dl_302");
        let mgr = Arc::new(V2SessionManager::new().unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let dep = format!("http://{addr}");
        let snap = mgr
            .activate_with_root(
                &root,
                &dep,
                "usr_dl_302",
                "sess_dl_302",
                Some("secret_dl_bearer_tok".into()),
                None,
                None,
            )
            .await
            .unwrap();

        let body_bytes = b"oss-redirected-attachment-payload";
        let (hops_tx, hops_rx) = tokio::sync::oneshot::channel::<(String, String)>();
        let redirect_location = format!("http://{addr}/oss/obj?X-Amz-Signature=deadbeef");
        tokio::spawn(async move {
            async fn read_http_req(sock: &mut tokio::net::TcpStream) -> String {
                let mut buf = Vec::new();
                let mut tmp = [0_u8; 2048];
                loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
                String::from_utf8_lossy(&buf).into_owned()
            }

            let (mut sock1, _) = listener.accept().await.unwrap();
            let hop1 = read_http_req(&mut sock1).await;
            let resp1 = format!(
                "HTTP/1.1 302 Found\r\nLocation: {redirect_location}\r\nX-Request-Id: req_hop1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let _ = sock1.write_all(resp1.as_bytes()).await;
            let _ = sock1.flush().await;

            let (mut sock2, _) = listener.accept().await.unwrap();
            let hop2 = read_http_req(&mut sock2).await;
            let resp2_head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_bytes.len()
            );
            let _ = sock2.write_all(resp2_head.as_bytes()).await;
            let _ = sock2.write_all(body_bytes).await;
            let _ = sock2.flush().await;

            let _ = hops_tx.send((hop1, hop2));
        });

        let out = download_attachment_core(
            &mgr,
            V2DownloadAttachmentInput {
                url: format!("http://{addr}/api/v2/attachments/att_302_1/content"),
                attachment_id: "att_302_1".into(),
                room_id: "room_302".into(),
                file_name: "report.bin".into(),
                content_type: "application/octet-stream".into(),
                expires_at: None,
                transfer_id: Some("dl_302_1".into()),
                session_epoch: snap.session_epoch,
            },
            Duration::from_secs(5),
        )
        .await
        .unwrap();

        assert_eq!(out.status, 200);
        assert_eq!(out.byte_size, body_bytes.len() as u64);
        let rel_path = out.rel_path.expect("rel_path");
        assert!(rel_path.starts_with("attachments/"), "got: {rel_path}");
        let local_path = out.local_path.expect("local_path");
        assert_eq!(std::fs::read(&local_path).unwrap(), body_bytes);

        let (hop1, hop2) = hops_rx.await.unwrap();
        let hop1_lower = hop1.to_ascii_lowercase();
        let hop2_lower = hop2.to_ascii_lowercase();

        // 首跳携带鉴权头访问 /api/v2/attachments/{id}/content
        assert!(hop1.starts_with("GET /api/v2/attachments/att_302_1/content HTTP/1.1"));
        assert!(hop1_lower.contains("authorization: bearer secret_dl_bearer_tok"));

        // 同源 302 第二跳严禁携带 Authorization / Cookie / X-CSRF-Token / X-Request-Id
        assert!(hop2.starts_with("GET /oss/obj?X-Amz-Signature=deadbeef HTTP/1.1"));
        assert!(
            !hop2_lower.contains("authorization:"),
            "hop2 leaked Authorization: {hop2}"
        );
        assert!(
            !hop2_lower.contains("cookie:"),
            "hop2 leaked Cookie: {hop2}"
        );
        assert!(
            !hop2_lower.contains("x-csrf-token:"),
            "hop2 leaked X-CSRF-Token: {hop2}"
        );
        assert!(
            !hop2_lower.contains("x-request-id:"),
            "hop2 leaked X-Request-Id: {hop2}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_local_input_path_accepts_regular_and_decodes_file_url_and_rejects_invalid() {
        // 1) 常规本地路径原样返回
        assert_eq!(
            resolve_local_input_path("/var/mobile/Containers/Data/photo.png").unwrap(),
            PathBuf::from("/var/mobile/Containers/Data/photo.png")
        );
        assert_eq!(
            resolve_local_input_path(r"C:\Users\alice\docs\report.pdf").unwrap(),
            PathBuf::from(r"C:\Users\alice\docs\report.pdf")
        );

        // 2) file:// URL 自动解码 %20 空格与 UTF-8 中文 percent-encoding
        #[cfg(windows)]
        {
            let decoded = resolve_local_input_path(
                "file:///C:/Users/alice/my%20docs/%E6%B5%8B%E8%AF%95%20%E6%96%87%E4%BB%B6.txt",
            )
            .unwrap();
            assert_eq!(
                decoded,
                PathBuf::from(r"C:\Users\alice\my docs\测试 文件.txt")
            );
        }
        #[cfg(not(windows))]
        {
            let decoded = resolve_local_input_path(
                "file:///var/mobile/my%20docs/%E6%B5%8B%E8%AF%95%20%E6%96%87%E4%BB%B6.txt",
            )
            .unwrap();
            assert_eq!(decoded, PathBuf::from("/var/mobile/my docs/测试 文件.txt"));
        }

        // 3) 拒绝空字符串与纯空白
        assert!(resolve_local_input_path("").is_err());
        assert!(resolve_local_input_path("   \t\n  ").is_err());

        // 4) 拒绝非 file:// 协议 scheme
        for bad in [
            "http://192.168.8.83/a.png",
            "https://example.com/a.png",
            "content://media/external/images/media/42",
            "ftp://example.com/file.bin",
            "data:image/png;base64,AAAA",
        ] {
            let err = resolve_local_input_path(bad).unwrap_err();
            assert!(
                err.contains("UPLOAD_INVALID_PATH"),
                "expected UPLOAD_INVALID_PATH for {bad}, got: {err}"
            );
        }

        // 5) 拒绝畸形 file:// URL
        assert!(resolve_local_input_path("file://").is_err());
    }
}
