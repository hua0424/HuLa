use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::json;

/// network.log 所在目录（与 tauri-plugin-log 的 LogDir 同目录）。
/// 在应用启动时由 `init_network_log_dir` 解析 AppHandle 后写入一次。
static NETWORK_LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 在应用启动阶段（持有 AppHandle 时）初始化 network.log 的写入目录。
/// 仅设置一次；重复调用无副作用。
pub fn init_network_log_dir(dir: PathBuf) {
    let _ = NETWORK_LOG_DIR.set(dir);
}

/// 仅包含脱敏后的响应诊断元数据，严禁承载 body、token、Cookie 或 query。
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct NetworkLogMeta<'a> {
    pub body_len: Option<usize>,
    pub content_type: Option<&'a str>,
    pub final_url_path: Option<&'a str>,
}

/// 对 Content-Type 仅保留媒体类型（剥离 charset / boundary 等参数），防止泄漏参数值或控制字符。
fn sanitize_content_type(raw: &str) -> Option<String> {
    let media_type = raw.split(';').next()?.trim();
    if media_type.is_empty() {
        return None;
    }
    let cleaned: String = media_type
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '.' | '+'))
        .take(64)
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// 对 URL 路径剥离可能残留的 scheme://user:pass@host、query / fragment 与控制字符，确保永不记录敏感参数或凭据。
fn sanitize_url_path(raw: &str) -> Option<String> {
    let cleaned_raw: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
    if cleaned_raw.is_empty() {
        return None;
    }
    let path_only = if let Ok(parsed) = url::Url::parse(&cleaned_raw) {
        parsed.path().to_string()
    } else {
        cleaned_raw
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let cleaned: String = path_only.chars().take(256).collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn append_network_log_line(
    dir: &Path,
    method: &str,
    path: &str,
    status: Option<u16>,
    elapsed_ms: u64,
    error: Option<&str>,
    meta: NetworkLogMeta<'_>,
) {
    let ts = chrono::Utc::now().to_rfc3339();
    let safe_path = sanitize_url_path(path).unwrap_or_else(|| "/".to_string());
    let is_non_2xx = status.is_some_and(|s| !(200..300).contains(&s));
    let is_empty_body = meta.body_len == Some(0);
    let include_diag = is_non_2xx || is_empty_body || error.is_some();

    let mut record = serde_json::Map::new();
    record.insert("ts".to_string(), json!(ts));
    record.insert("method".to_string(), json!(method));
    record.insert("url".to_string(), json!(safe_path));
    record.insert("status".to_string(), json!(status));
    record.insert("elapsed_ms".to_string(), json!(elapsed_ms));
    record.insert("body_len".to_string(), json!(meta.body_len));
    record.insert("error".to_string(), json!(error));

    if include_diag {
        if let Some(ct) = meta.content_type.and_then(sanitize_content_type) {
            record.insert("content_type".to_string(), json!(ct));
        }
        if let Some(final_path) = meta.final_url_path.and_then(sanitize_url_path) {
            record.insert("final_url_path".to_string(), json!(final_path));
        }
    }

    let line = serde_json::Value::Object(record).to_string();
    let log_path = dir.join("network.log");

    // 所有 IO 失败均忽略，保证日志副作用永不破坏请求。
    let _ = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(&log_path)
        .and_then(|mut file| writeln!(file, "{}", line));
}

/// 向 network.log 追加一行 JSON 记录，供测试断言后端调用。
///
/// 仅记录 method/path/status/elapsed/body_len/error（非 2xx、空体或存在错误时附加脱敏 content_type 与最终 URL path）；
/// 绝不记录请求/响应体、query 参数或任何 token/鉴权头。
/// 写日志失败时静默吞掉，绝不影响请求本身。
pub(crate) fn log_network(
    method: &str,
    path: &str,
    status: Option<u16>,
    elapsed_ms: u64,
    error: Option<&str>,
    meta: NetworkLogMeta<'_>,
) {
    let Some(dir) = NETWORK_LOG_DIR.get() else {
        // 未初始化（如尚未启动完成）时直接跳过，不阻断请求。
        return;
    };

    append_network_log_line(dir, method, path, status, elapsed_ms, error, meta);
}

#[cfg(test)]
mod tests {
    use super::{NetworkLogMeta, append_network_log_line, sanitize_url_path};

    #[test]
    fn sanitize_url_path_strips_scheme_userinfo_host_query_and_fragment() {
        assert_eq!(
            sanitize_url_path(
                "https://alice:secret_pw@api.example.com:8443/api/v2/files?X-Amz-Signature=sig123#frag"
            ),
            Some("/api/v2/files".to_string())
        );
        assert_eq!(
            sanitize_url_path("http://user:pass@example.com?token=secret"),
            Some("/".to_string())
        );
        assert_eq!(
            sanitize_url_path("/api/v2/auth/login?ticket=secret_q#hash"),
            Some("/api/v2/auth/login".to_string())
        );
        assert_eq!(sanitize_url_path("   \r\n  "), None);
    }

    #[test]
    fn writes_diag_fields_when_2xx_body_read_fails_and_strips_full_url_secrets() {
        let dir = std::env::temp_dir().join(format!("hula_v2_netlog_err_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        append_network_log_line(
            &dir,
            "POST",
            "https://alice:secret_pw@example.com/api/v2/auth/login?token=secret_q",
            Some(200),
            33,
            Some("error decoding response body"),
            NetworkLogMeta {
                body_len: None,
                content_type: Some("application/json; charset=utf-8; secret=ct_secret"),
                final_url_path: Some(
                    "https://bob:redir_pw@cdn.example.com/portal/login?sig=presigned_secret#top",
                ),
            },
        );

        let content = std::fs::read_to_string(dir.join("network.log")).unwrap();
        let line: serde_json::Value = serde_json::from_str(content.trim()).unwrap();
        assert_eq!(line["status"], 200);
        assert!(line["body_len"].is_null());
        assert_eq!(line["error"], "error decoding response body");
        assert_eq!(line["url"], "/api/v2/auth/login");
        assert_eq!(line["content_type"], "application/json");
        assert_eq!(line["final_url_path"], "/portal/login");

        assert!(!content.contains("secret_pw"));
        assert!(!content.contains("secret_q"));
        assert!(!content.contains("ct_secret"));
        assert!(!content.contains("redir_pw"));
        assert!(!content.contains("presigned_secret"));
        assert!(!content.contains("example.com"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_json_line_to_network_log_without_blocking() {
        let dir = std::env::temp_dir().join(format!("hula_v2_netlog_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        append_network_log_line(
            &dir,
            "POST",
            "/api/v2/auth/login",
            Some(200),
            42,
            None,
            NetworkLogMeta {
                body_len: Some(256),
                content_type: Some("application/json; charset=utf-8"),
                final_url_path: Some("/api/v2/auth/login"),
            },
        );
        append_network_log_line(
            &dir,
            "GET",
            "/api/v2/rooms",
            Some(500),
            12,
            Some("http_error"),
            NetworkLogMeta {
                body_len: Some(64),
                content_type: Some("text/html; charset=utf-8; token=secret_ct"),
                final_url_path: Some("/error/500?access_token=secret_tok#frag"),
            },
        );
        append_network_log_line(
            &dir,
            "POST",
            "/api/v2/auth/login?ticket=secret_q",
            Some(200),
            18,
            None,
            NetworkLogMeta {
                body_len: Some(0),
                content_type: Some("Text/Plain; boundary=secret_b"),
                final_url_path: Some("/portal/empty?token=secret_redir"),
            },
        );

        let content = std::fs::read_to_string(dir.join("network.log")).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 3);

        // 2xx 且非空响应体：记录 body_len，不记录多余的 content_type / final_url_path
        let first: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(first["method"], "POST");
        assert_eq!(first["url"], "/api/v2/auth/login");
        assert_eq!(first["status"], 200);
        assert_eq!(first["elapsed_ms"], 42);
        assert_eq!(first["body_len"], 256);
        assert!(first["error"].is_null());
        assert!(first.get("content_type").is_none());
        assert!(first.get("final_url_path").is_none());

        // 非 2xx：记录 body_len、脱敏 content_type 与剥离 query/fragment 的 final_url_path
        let second: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(second["method"], "GET");
        assert_eq!(second["url"], "/api/v2/rooms");
        assert_eq!(second["status"], 500);
        assert_eq!(second["body_len"], 64);
        assert_eq!(second["error"], "http_error");
        assert_eq!(second["content_type"], "text/html");
        assert_eq!(second["final_url_path"], "/error/500");

        // 2xx 但空体（body_len == 0）：同样补充脱敏 content_type 与最终 URL path，且不泄漏任何 query/token
        let third: serde_json::Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(third["method"], "POST");
        assert_eq!(third["url"], "/api/v2/auth/login");
        assert_eq!(third["status"], 200);
        assert_eq!(third["body_len"], 0);
        assert_eq!(third["content_type"], "text/plain");
        assert_eq!(third["final_url_path"], "/portal/empty");

        assert!(!content.contains("secret_ct"));
        assert!(!content.contains("secret_tok"));
        assert!(!content.contains("secret_q"));
        assert!(!content.contains("secret_b"));
        assert!(!content.contains("secret_redir"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
