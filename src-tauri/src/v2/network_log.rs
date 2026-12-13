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

fn append_network_log_line(
    dir: &Path,
    method: &str,
    path: &str,
    status: Option<u16>,
    elapsed_ms: u64,
    error: Option<&str>,
) {
    let ts = chrono::Utc::now().to_rfc3339();
    let record = json!({
        "ts": ts,
        "method": method,
        "url": path,
        "status": status,
        "elapsed_ms": elapsed_ms,
        "error": error,
    });

    let line = record.to_string();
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
/// 仅记录 method/path/status/elapsed/error；绝不记录请求体或任何 token/鉴权头。
/// 写日志失败时静默吞掉，绝不影响请求本身。
pub(crate) fn log_network(
    method: &str,
    path: &str,
    status: Option<u16>,
    elapsed_ms: u64,
    error: Option<&str>,
) {
    let Some(dir) = NETWORK_LOG_DIR.get() else {
        // 未初始化（如尚未启动完成）时直接跳过，不阻断请求。
        return;
    };

    append_network_log_line(dir, method, path, status, elapsed_ms, error);
}

#[cfg(test)]
mod tests {
    use super::append_network_log_line;

    #[test]
    fn writes_json_line_to_network_log_without_blocking() {
        let dir = std::env::temp_dir().join(format!("hula_v2_netlog_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        append_network_log_line(&dir, "POST", "/api/v2/auth/login", Some(200), 42, None);
        append_network_log_line(
            &dir,
            "GET",
            "/api/v2/rooms",
            Some(500),
            12,
            Some("http_error"),
        );

        let content = std::fs::read_to_string(dir.join("network.log")).unwrap();
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 2);

        let first: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(first["method"], "POST");
        assert_eq!(first["url"], "/api/v2/auth/login");
        assert_eq!(first["status"], 200);
        assert_eq!(first["elapsed_ms"], 42);
        assert!(first["error"].is_null());

        let second: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(second["method"], "GET");
        assert_eq!(second["url"], "/api/v2/rooms");
        assert_eq!(second["status"], 500);
        assert_eq!(second["error"], "http_error");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
