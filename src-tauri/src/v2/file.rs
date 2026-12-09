use crate::v2::scope::{AccountPaths, safe_remove_temp_file, validate_path_within_dir};
use crate::v2::session::V2SessionManager;
use crate::v2::storage;
use bytes::Bytes;
use entity::v2::V2AttachmentRecord;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const V2_UPLOAD_PROGRESS_EVENT: &str = "v2-upload-progress";
pub const MAX_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_AVATAR_BYTES: u64 = 2 * 1024 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;
pub const DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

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
pub struct V2DownloadAttachmentInput {
    pub url: String,
    pub attachment_id: String,
    pub room_id: String,
    pub file_name: String,
    pub content_type: String,
    pub expires_at: Option<String>,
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
    pub sha256: Option<String>,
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

fn sanitize_filename_ext(file_name: &str) -> String {
    let ext = Path::new(file_name)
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

fn sanitize_attachment_id(attachment_id: &str) -> String {
    let safe: String = attachment_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if safe.is_empty() {
        crate::v2::scope::sha256_hex(attachment_id.as_bytes())[..24].to_string()
    } else {
        safe
    }
}

pub async fn upload_multipart_core(
    manager: &Arc<V2SessionManager>,
    input: V2UploadMultipartInput,
    chunk_idle_timeout: Duration,
    on_progress: Option<Arc<dyn Fn(V2UploadProgressPayload) + Send + Sync>>,
) -> Result<V2UploadMultipartOutput, String> {
    let binding = manager.get_binding_for_epoch(input.session_epoch).await?;

    let path = PathBuf::from(&input.file_path);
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
    if total_size > max_bytes {
        return Err(format!(
            "FILE_TOO_LARGE: byteSize={total_size} exceeds limit={max_bytes}"
        ));
    }

    let file = tokio::fs::File::open(&path)
        .await
        .map_err(|e| format!("打开本地文件失败 ({}): {e}", input.file_path))?;

    let loaded = Arc::new(AtomicU64::new(0));
    let last_activity_ms = Arc::new(AtomicU64::new(now_epoch_ms()));
    let hasher = Arc::new(std::sync::Mutex::new(Sha256::new()));
    let loaded_clone = Arc::clone(&loaded);
    let last_activity_clone = Arc::clone(&last_activity_ms);
    let hasher_clone = Arc::clone(&hasher);
    let manager_clone = Arc::clone(manager);
    let upload_id = input.upload_id.clone();
    let epoch = input.session_epoch;

    let stream = futures_util::stream::try_unfold(file, move |mut f| {
        let loaded_ref = Arc::clone(&loaded_clone);
        let activity_ref = Arc::clone(&last_activity_clone);
        let hasher_ref = Arc::clone(&hasher_clone);
        let mgr_ref = Arc::clone(&manager_clone);
        let progress_cb = on_progress.clone();
        let uid = upload_id.clone();
        async move {
            if mgr_ref.current_epoch() != epoch {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "SESSION_EPOCH_STALE",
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
            buf.truncate(n);
            activity_ref.store(now_epoch_ms(), Ordering::Relaxed);
            if let Ok(mut guard) = hasher_ref.lock() {
                guard.update(&buf);
            }
            let current = loaded_ref.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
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
    let mut part = reqwest::multipart::Part::stream_with_length(body, total_size)
        .file_name(input.file_name.clone());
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
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
        }
        _ = wait_stream_idle_timeout(&last_activity_ms, chunk_idle_timeout) => {
            return Err("UPLOAD_IDLE_TIMEOUT: 流式上传空闲超时".into());
        }
        res = req.send() => {
            if manager.current_epoch() != epoch {
                return Err(format!("SESSION_EPOCH_STALE: upload aborted epoch={epoch}"));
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

    let body_text = tokio::select! {
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: upload response aborted epoch={epoch}"));
        }
        res = tokio::time::timeout(chunk_idle_timeout, response.text()) => {
            match res {
                Ok(Ok(text)) => text,
                Ok(Err(e)) => return Err(format!("UPLOAD_BODY_ERROR: {e}")),
                Err(_) => return Err("UPLOAD_IDLE_TIMEOUT: 读取上传响应超时".into()),
            }
        }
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

pub async fn download_attachment_core(
    manager: &Arc<V2SessionManager>,
    input: V2DownloadAttachmentInput,
    chunk_idle_timeout: Duration,
) -> Result<V2DownloadAttachmentOutput, String> {
    let epoch = input.session_epoch;
    let binding = manager.get_binding_for_epoch(epoch).await?;

    // 先检查本地附件索引是否已存在且物理文件严格位于当前账号 attachments/ 目录内
    if let Some(meta) = storage::get_attachment_meta_db(&binding.db, &input.attachment_id).await? {
        if let Some(rel) = meta.local_path_or_key.as_ref() {
            let abs = binding.paths.root.join(rel);
            if let Ok(canonical) = validate_path_within_dir(&abs, &binding.paths.attachments_dir) {
                return Ok(V2DownloadAttachmentOutput {
                    status: 200,
                    request_id: "local-cache".to_string(),
                    local_path: Some(canonical.to_string_lossy().to_string()),
                    rel_path: Some(rel.clone()),
                    byte_size: meta.byte_size.max(0) as u64,
                    sha256: meta.sha256,
                    error_body: None,
                });
            }
        }
    }

    let request_id = uuid::Uuid::new_v4().to_string();
    let mut req = manager
        .streaming_client()
        .get(&input.url)
        .header("X-Request-Id", &request_id)
        .header("Cache-Control", "no-store");
    if let Some(token) = binding.access_token.as_ref() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    let mut cancel_rx = manager.subscribe_epoch_cancel();
    let response = tokio::select! {
        _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
            return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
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

    let status = response.status().as_u16();
    let resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or(request_id);

    if status != 200 {
        let error_body = response.text().await.unwrap_or_default();
        return Ok(V2DownloadAttachmentOutput {
            status,
            request_id: resp_request_id,
            local_path: None,
            rel_path: None,
            byte_size: 0,
            sha256: None,
            error_body: Some(error_body),
        });
    }

    binding.paths.ensure_dirs()?;
    let ext = sanitize_filename_ext(&input.file_name);
    let safe_id = sanitize_attachment_id(&input.attachment_id);
    let final_filename = format!("{safe_id}.{ext}");
    let rel_path = format!("attachments/{final_filename}");
    let final_path = binding.paths.attachments_dir.join(&final_filename);
    let tmp_path = binding
        .paths
        .tmp_dir
        .join(format!("dl_{}.part", uuid::Uuid::new_v4()));

    let mut tmp_file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("创建临时下载文件失败: {e}"))?;
    let mut byte_stream = response.bytes_stream();
    let mut hasher = Sha256::new();
    let mut total_bytes: u64 = 0;

    let stream_result: Result<(), String> = async {
        loop {
            let next_chunk = tokio::select! {
                _ = V2SessionManager::wait_epoch_cancelled(&mut cancel_rx, epoch) => {
                    return Err(format!("SESSION_EPOCH_STALE: download aborted epoch={epoch}"));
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
            let chunk = chunk_res.map_err(|e| format!("读取下载流失败: {e}"))?;
            total_bytes += chunk.len() as u64;
            if total_bytes > MAX_ATTACHMENT_BYTES {
                return Err("DOWNLOAD_TOO_LARGE: 附件大小超出 50 MiB 上限".into());
            }
            hasher.update(&chunk);
            tmp_file
                .write_all(&chunk)
                .await
                .map_err(|e| format!("写入下载临时文件失败: {e}"))?;
        }
        tmp_file
            .flush()
            .await
            .map_err(|e| format!("刷新下载文件失败: {e}"))?;
        Ok(())
    }
    .await;

    drop(tmp_file);
    if let Err(err) = stream_result {
        let _ = safe_remove_temp_file(&tmp_path, &binding.paths.tmp_dir);
        return Err(err);
    }

    if let Err(err) = manager.require_epoch(epoch) {
        let _ = safe_remove_temp_file(&tmp_path, &binding.paths.tmp_dir);
        return Err(err);
    }

    if let Ok(meta) = std::fs::symlink_metadata(&final_path) {
        if meta.file_type().is_symlink() {
            let _ = safe_remove_temp_file(&tmp_path, &binding.paths.tmp_dir);
            return Err("PATH_SYMLINK_REJECTED: 目标附件路径存在不可信符号链接".into());
        }
        let _ = tokio::fs::remove_file(&final_path).await;
    }

    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .map_err(|e| {
            let _ = safe_remove_temp_file(&tmp_path, &binding.paths.tmp_dir);
            format!("落盘附件失败: {e}")
        })?;

    if let Err(err) = manager.require_epoch(epoch) {
        return Err(err);
    }

    let digest = hasher.finalize();
    let mut sha256 = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut sha256, "{b:02x}");
    }

    storage::upsert_attachment_meta_db(
        &binding.db,
        &V2AttachmentRecord {
            attachment_id: input.attachment_id,
            room_id: input.room_id,
            file_name: input.file_name,
            content_type: input.content_type,
            byte_size: total_bytes as i64,
            sha256: Some(sha256.clone()),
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
        sha256: Some(sha256),
        error_body: None,
    })
}

/// 零整文件读入内存的流式 multipart 上传（支持 <=50 MiB 附件与 <=2 MiB 头像），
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
        .join(format!("up_{}.{ext}", uuid::Uuid::new_v4()));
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

/// 解析并强校验当前账号 `attachments/` 内真实常规附件路径，供原生 opener 打开。
#[tauri::command]
pub async fn v2_resolve_local_attachment_path(
    state: State<'_, crate::AppData>,
    attachment_id: String,
    session_epoch: u64,
) -> Result<String, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    let meta = storage::get_attachment_meta_db(&binding.db, &attachment_id)
        .await?
        .ok_or_else(|| "ATTACHMENT_NOT_FOUND: 本地不存在该附件索引".to_string())?;
    let rel = meta
        .local_path_or_key
        .ok_or_else(|| "ATTACHMENT_NOT_CACHED: 附件尚未下载到本地".to_string())?;
    let abs = binding.paths.root.join(rel);
    let canonical = validate_path_within_dir(&abs, &binding.paths.attachments_dir)?;
    Ok(canonical.to_string_lossy().to_string())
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
}
