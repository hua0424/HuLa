use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::Manager;

const HASHED_SEGMENT_PREFIX: &str = "_h_";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountPaths {
    pub root: PathBuf,
    pub db_path: PathBuf,
    pub attachments_dir: PathBuf,
    pub tmp_dir: PathBuf,
}

pub fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// 与前端 `normalizeDeploymentKey` 及旧 `normalize_backend_key` 严格同源的规范化规则：
/// - 仅允许 http / https 协议且必须有有效 host
/// - 小写 scheme/host、去掉默认端口（80/443）、去除末尾 /
/// - 拒绝 userinfo、query（含裸 ?）、fragment（含裸 #）
pub fn normalize_deployment_key(raw_base_url: &str) -> Result<String, String> {
    let trimmed = raw_base_url.trim();
    if trimmed.is_empty() {
        return Err("部署地址不能为空".into());
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err("部署地址不允许包含 query 或 fragment".into());
    }
    let mut url =
        url::Url::parse(trimmed).map_err(|_| format!("无效的部署地址: {raw_base_url}"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("部署地址必须是无凭据/查询/片段的 HTTP(S) 地址".into());
    }
    let path = url.path().trim_end_matches('/').to_string();
    url.set_path(if path.is_empty() { "/" } else { &path });
    Ok(url.to_string().trim_end_matches('/').to_string())
}

pub fn compute_deployment_hash(deployment_key: &str) -> Result<String, String> {
    let normalized = normalize_deployment_key(deployment_key)?;
    Ok(sha256_hex(normalized.as_bytes())[..16].to_string())
}

/// 与前端 `encodeSafeAccountKey` 严格一致：
/// - 不假设纯数字，支持字母、连字符、下划线、UUID、Unicode 等任意非空 account.id
/// - 拒绝空串与纯空白，防止路径穿越（.. / \ 等）及超长目录名冲突
pub fn encode_safe_account_key(account_id: &str) -> Result<String, String> {
    let trimmed = account_id.trim();
    if trimmed.is_empty() {
        return Err("accountId 不能为空".into());
    }
    let is_safe_segment = trimmed == account_id
        && account_id.len() <= 64
        && !account_id.starts_with(HASHED_SEGMENT_PREFIX)
        && account_id
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && account_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');

    if is_safe_segment {
        Ok(account_id.to_string())
    } else {
        Ok(format!(
            "{HASHED_SEGMENT_PREFIX}{}",
            &sha256_hex(account_id.as_bytes())[..24]
        ))
    }
}

pub fn build_account_scope_segment(
    deployment_key: &str,
    account_id: &str,
) -> Result<String, String> {
    let dep_hash = compute_deployment_hash(deployment_key)?;
    let acc_seg = encode_safe_account_key(account_id)?;
    Ok(format!("{dep_hash}_{acc_seg}"))
}

/// 统一 V2 数据根目录：优先 `HULA_V2_DATA_DIR`（供自动化测试隔离），否则 `$APPDATA/aichat_v2`；
/// 绝不写 `src-tauri/` 或 `resource_dir()`。
pub fn resolve_v2_data_root(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(override_dir) = std::env::var("HULA_V2_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let app_data = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取 app_data_dir: {e}"))?;
    Ok(app_data.join("aichat_v2"))
}

impl AccountPaths {
    pub fn from_data_root(
        data_root: &Path,
        deployment_key: &str,
        account_id: &str,
    ) -> Result<Self, String> {
        let segment = build_account_scope_segment(deployment_key, account_id)?;
        let root = data_root.join("accounts").join(segment);
        Ok(Self {
            db_path: root.join("aichat_v2.sqlite"),
            attachments_dir: root.join("attachments"),
            tmp_dir: root.join("tmp"),
            root,
        })
    }

    pub fn ensure_dirs(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.root)
            .map_err(|e| format!("创建账号目录失败 ({}): {e}", self.root.display()))?;
        std::fs::create_dir_all(&self.attachments_dir)
            .map_err(|e| format!("创建附件目录失败 ({}): {e}", self.attachments_dir.display()))?;
        std::fs::create_dir_all(&self.tmp_dir)
            .map_err(|e| format!("创建暂存目录失败 ({}): {e}", self.tmp_dir.display()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_deployment_keys_and_rejects_unsafe_urls() {
        assert_eq!(
            normalize_deployment_key("HTTP://EXAMPLE.COM:80/api/v2/").unwrap(),
            "http://example.com/api/v2"
        );
        assert_eq!(
            normalize_deployment_key("HTTPS://Chat.Example.COM:443///").unwrap(),
            "https://chat.example.com"
        );
        assert!(normalize_deployment_key("").is_err());
        assert!(normalize_deployment_key("http://user:pass@example.com/api/v2").is_err());
        assert!(normalize_deployment_key("http://example.com/api/v2?foo=1").is_err());
        assert!(normalize_deployment_key("http://example.com/api/v2#frag").is_err());
        assert!(normalize_deployment_key("file:///tmp/db").is_err());
    }

    #[test]
    fn encodes_safe_account_keys_for_non_numeric_and_traversal_inputs() {
        assert_eq!(
            encode_safe_account_key("usr_alice-01").unwrap(),
            "usr_alice-01"
        );
        assert_eq!(encode_safe_account_key("10001").unwrap(), "10001");

        let traversal = encode_safe_account_key("../../../etc/passwd").unwrap();
        assert!(traversal.starts_with("_h_"));
        assert!(!traversal.contains(".."));
        assert!(!traversal.contains('/'));

        let overlong = encode_safe_account_key(&"a".repeat(128)).unwrap();
        assert!(overlong.starts_with("_h_"));
        assert!(overlong.len() <= 64);

        let prefixed = encode_safe_account_key("_h_deadbeef").unwrap();
        assert_ne!(prefixed, "_h_deadbeef");
        assert!(prefixed.starts_with("_h_"));

        assert!(encode_safe_account_key("").is_err());
        assert!(encode_safe_account_key("   ").is_err());
    }
}
