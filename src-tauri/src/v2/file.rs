use crate::v2::scope::AccountPaths;
use crate::v2::storage;
use bytes::Bytes;
use entity::v2::V2AttachmentRecord;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const V2_UPLOAD_PROGRESS_EVENT: &str = "v2-upload-progress";
const MAX_ATTACHMENT_BYTES: u64 = 50 * 1024 * 1024;
const MAX_AVATAR_BYTES: u64 = 2 * 1024 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;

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

/// 零整文件读入内存的流式 multipart 上传（支持 <=50 MiB 附件与 <=2 MiB 头像），
/// 边流式读取边上报进度与计算本地 SHA-256。
#[tauri::command]
pub async fn v2_upload_multipart(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    input: V2UploadMultipartInput,
) -> Result<V2UploadMultipartOutput, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(input.session_epoch)
        .await?;

    let path = PathBuf::from(&input.file_path);
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("读取本地文件失败 ({}): {e}", input.file_path))?;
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
    let hasher = Arc::new(std::sync::Mutex::new(Sha256::new()));
    let loaded_clone = Arc::clone(&loaded);
    let hasher_clone = Arc::clone(&hasher);
    let app_clone = app_handle.clone();
    let upload_id = input.upload_id.clone();
    let epoch = input.session_epoch;

    let stream = futures_util::stream::try_unfold(file, move |mut f| {
        let loaded_ref = Arc::clone(&loaded_clone);
        let hasher_ref = Arc::clone(&hasher_clone);
        let app_ref = app_clone.clone();
        let uid = upload_id.clone();
        async move {
            let mut buf = vec![0_u8; STREAM_CHUNK_SIZE];
            let n = f.read(&mut buf).await?;
            if n == 0 {
                return Ok::<Option<(Bytes, tokio::fs::File)>, std::io::Error>(None);
            }
            buf.truncate(n);
            if let Ok(mut guard) = hasher_ref.lock() {
                guard.update(&buf);
            }
            let current = loaded_ref.fetch_add(n as u64, Ordering::Relaxed) + n as u64;
            let _ = app_ref.emit(
                V2_UPLOAD_PROGRESS_EVENT,
                V2UploadProgressPayload {
                    upload_id: uid,
                    session_epoch: epoch,
                    loaded: current,
                    total: total_size,
                },
            );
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
    let mut req = state
        .v2_session
        .http_client()
        .post(&input.url)
        .header("X-Request-Id", &request_id)
        .multipart(form);
    if let Some(token) = binding.access_token.as_ref() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    let response = req
        .send()
        .await
        .map_err(|e| format!("UPLOAD_NETWORK_ERROR: {e}"))?;
    let status = response.status().as_u16();
    let resp_request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .unwrap_or(request_id);
    let body_text = response
        .text()
        .await
        .map_err(|e| format!("UPLOAD_BODY_ERROR: {e}"))?;

    state.v2_session.require_epoch(input.session_epoch)?;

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

/// 下载受保护附件并落盘至当前账号隔离目录 `attachments/`，写入 `v2_attachments_local`；
/// 72h 过期后离线直接命中本地文件。
#[tauri::command]
pub async fn v2_download_attachment(
    state: State<'_, crate::AppData>,
    input: V2DownloadAttachmentInput,
) -> Result<V2DownloadAttachmentOutput, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(input.session_epoch)
        .await?;

    // 先检查本地附件索引是否已存在且物理文件可读
    if let Some(meta) = storage::get_attachment_meta_db(&binding.db, &input.attachment_id).await? {
        if let Some(rel) = meta.local_path_or_key.as_ref() {
            let abs = binding.paths.root.join(rel);
            if abs.is_file() {
                return Ok(V2DownloadAttachmentOutput {
                    status: 200,
                    request_id: "local-cache".to_string(),
                    local_path: Some(abs.to_string_lossy().to_string()),
                    rel_path: Some(rel.clone()),
                    byte_size: meta.byte_size.max(0) as u64,
                    sha256: meta.sha256,
                    error_body: None,
                });
            }
        }
    }

    let request_id = uuid::Uuid::new_v4().to_string();
    let mut req = state
        .v2_session
        .http_client()
        .get(&input.url)
        .header("X-Request-Id", &request_id)
        .header("Cache-Control", "no-store");
    if let Some(token) = binding.access_token.as_ref() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    let response = req
        .send()
        .await
        .map_err(|e| format!("DOWNLOAD_NETWORK_ERROR: {e}"))?;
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

    while let Some(chunk_res) = byte_stream.next().await {
        if state.v2_session.current_epoch() != input.session_epoch {
            drop(tmp_file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(format!(
                "SESSION_EPOCH_STALE: download aborted epoch={}",
                input.session_epoch
            ));
        }
        let chunk = chunk_res.map_err(|e| format!("读取下载流失败: {e}"))?;
        total_bytes += chunk.len() as u64;
        if total_bytes > MAX_ATTACHMENT_BYTES {
            drop(tmp_file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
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
    drop(tmp_file);

    state.v2_session.require_epoch(input.session_epoch)?;
    if final_path.exists() {
        let _ = tokio::fs::remove_file(&final_path).await;
    }
    tokio::fs::rename(&tmp_path, &final_path)
        .await
        .map_err(|e| format!("落盘附件失败: {e}"))?;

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
    if target.starts_with(&binding.paths.tmp_dir) {
        let _ = tokio::fs::remove_file(&target).await;
    }
    Ok(())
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
