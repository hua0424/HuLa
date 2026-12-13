use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::Manager;

const HASHED_SEGMENT_PREFIX: &str = "_h_";
const PROTECTED_DB_FILENAMES: &[&str] = &[
    "aichat_v2.sqlite",
    "aichat_v2.sqlite-wal",
    "aichat_v2.sqlite-shm",
    "aichat_v2.sqlite-journal",
];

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
/// - 统一附带大小写敏感的 SHA-256 哈希后缀，避免 Windows/macOS 大小写不敏感文件系统将 `Alice` 与 `alice` 撞到同一目录
/// - 拒绝空串与纯空白，防止路径穿越（.. / \ 等）及超长目录名冲突
pub fn encode_safe_account_key(account_id: &str) -> Result<String, String> {
    let trimmed = account_id.trim();
    if trimmed.is_empty() {
        return Err("accountId 不能为空".into());
    }
    let digest = sha256_hex(account_id.as_bytes());
    let is_safe_segment = trimmed == account_id
        && account_id.len() <= 48
        && !account_id.starts_with(HASHED_SEGMENT_PREFIX)
        && account_id
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && account_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');

    if is_safe_segment {
        Ok(format!(
            "{}_{}",
            account_id.to_ascii_lowercase(),
            &digest[..12]
        ))
    } else {
        Ok(format!("{HASHED_SEGMENT_PREFIX}{}", &digest[..24]))
    }
}

fn is_reparse_or_symlink(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

pub fn is_protected_db_filename(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| {
            let lower = name.to_ascii_lowercase();
            PROTECTED_DB_FILENAMES.iter().any(|p| *p == lower)
        })
        .unwrap_or(false)
}

/// 严格校验 `target` 是 `allowed_dir` 内的真实常规文件：
/// - 拒绝包含 `..` 路径组件
/// - 拒绝主库文件（aichat_v2.sqlite / -wal / -shm / -journal）
/// - 使用 `symlink_metadata` 拒绝符号链接/目录/非常规文件，且校验中间目录不含符号链接
/// - canonicalize 后验证目标及其父目录均严格落在 `allowed_dir` 内
pub fn validate_path_within_dir(target: &Path, allowed_dir: &Path) -> Result<PathBuf, String> {
    if target.as_os_str().is_empty() {
        return Err("PATH_OUT_OF_BOUNDS: 目标路径不能为空".into());
    }
    for comp in target.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err("PATH_OUT_OF_BOUNDS: 拒绝包含上级目录引用 (..)".into());
        }
    }
    if is_protected_db_filename(target) {
        return Err("PATH_PROTECTED_DB: 禁止通过文件操作访问账号主库文件".into());
    }

    let allowed_meta = std::fs::symlink_metadata(allowed_dir)
        .map_err(|e| format!("PATH_OUT_OF_BOUNDS: 允许目录不可访问: {e}"))?;
    if is_reparse_or_symlink(&allowed_meta) || !allowed_meta.is_dir() {
        return Err("PATH_OUT_OF_BOUNDS: 允许目录不是有效常规目录".into());
    }
    let canonical_allowed = std::fs::canonicalize(allowed_dir)
        .map_err(|e| format!("PATH_OUT_OF_BOUNDS: 无法解析允许目录: {e}"))?;

    let target_meta = std::fs::symlink_metadata(target)
        .map_err(|e| format!("PATH_NOT_FOUND: 目标文件不存在或不可访问: {e}"))?;
    if is_reparse_or_symlink(&target_meta) {
        return Err("PATH_SYMLINK_REJECTED: 拒绝访问符号链接或重解析点".into());
    }
    if !target_meta.is_file() {
        return Err("PATH_NOT_REGULAR_FILE: 目标不是常规文件".into());
    }

    // 检查 target 及其各级父目录（直至 allowed_dir）均不为符号链接或目录连接点
    let mut cursor = target.parent();
    while let Some(dir) = cursor {
        if let Ok(meta) = std::fs::symlink_metadata(dir) {
            if is_reparse_or_symlink(&meta) {
                return Err("PATH_SYMLINK_REJECTED: 路径祖先包含符号链接或重解析点".into());
            }
        }
        if dir == allowed_dir {
            break;
        }
        if let Ok(canon_dir) = std::fs::canonicalize(dir) {
            if canon_dir == canonical_allowed {
                break;
            }
        }
        cursor = dir.parent();
    }

    let parent = target
        .parent()
        .ok_or_else(|| "PATH_OUT_OF_BOUNDS: 缺少父目录".to_string())?;
    let canonical_parent = std::fs::canonicalize(parent)
        .map_err(|e| format!("PATH_OUT_OF_BOUNDS: 无法解析父目录: {e}"))?;
    if !canonical_parent.starts_with(&canonical_allowed) {
        return Err("PATH_OUT_OF_BOUNDS: 父目录超出允许边界".into());
    }

    let canonical_target = std::fs::canonicalize(target)
        .map_err(|e| format!("PATH_OUT_OF_BOUNDS: 无法解析目标路径: {e}"))?;
    if !canonical_target.starts_with(&canonical_allowed) || canonical_target == canonical_allowed {
        return Err("PATH_OUT_OF_BOUNDS: 目标路径超出允许边界".into());
    }
    if is_protected_db_filename(&canonical_target) {
        return Err("PATH_PROTECTED_DB: 禁止访问账号主库文件".into());
    }
    Ok(canonical_target)
}

/// 仅允许删除 `allowed_tmp_dir` 内的真实常规临时文件。
pub fn safe_remove_temp_file(target: &Path, allowed_tmp_dir: &Path) -> Result<(), String> {
    let canonical = validate_path_within_dir(target, allowed_tmp_dir)?;
    std::fs::remove_file(&canonical).map_err(|e| format!("清理临时文件失败: {e}"))
}

/// 启动/激活账号时扫描并清理该账号 `tmp/` 目录内遗留的 `.part` 临时分片文件：
/// - 仅扫描 `tmp_dir` 直接子项，不递归且绝不触碰数据库文件、符号链接或 `attachments/`
pub fn sweep_stale_part_files(tmp_dir: &Path) -> usize {
    let Ok(dir_meta) = std::fs::symlink_metadata(tmp_dir) else {
        return 0;
    };
    if is_reparse_or_symlink(&dir_meta) || !dir_meta.is_dir() {
        return 0;
    }
    let Ok(entries) = std::fs::read_dir(tmp_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_part = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.to_ascii_lowercase().ends_with(".part"))
            .unwrap_or(false);
        if !is_part || is_protected_db_filename(&path) {
            continue;
        }
        if safe_remove_temp_file(&path, tmp_dir).is_ok() {
            removed += 1;
        }
    }
    removed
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
    fn encodes_safe_account_keys_for_non_numeric_case_sensitivity_and_traversal() {
        let alice_lower = encode_safe_account_key("alice").unwrap();
        let alice_upper = encode_safe_account_key("Alice").unwrap();
        assert_ne!(alice_lower, alice_upper);
        assert!(alice_lower.starts_with("alice_"));
        assert!(alice_upper.starts_with("alice_"));
        assert_eq!(alice_lower.len(), "alice_".len() + 12);

        let usr_key = encode_safe_account_key("usr_alice-01").unwrap();
        assert!(usr_key.starts_with("usr_alice-01_"));
        assert!(usr_key.len() <= 64);

        let num_key = encode_safe_account_key("10001").unwrap();
        assert!(num_key.starts_with("10001_"));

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

    #[test]
    fn safe_remove_temp_file_blocks_db_traversal_outside_and_symlinks() {
        let root = std::env::temp_dir().join(format!("hula_v2_scope_sec_{}", uuid::Uuid::new_v4()));
        let paths =
            AccountPaths::from_data_root(&root, "http://127.0.0.1:8088", "usr_sec").unwrap();
        paths.ensure_dirs().unwrap();

        // 1. 尝试清理账号主库 -> 拒绝且主库完好
        std::fs::write(&paths.db_path, b"sqlite-main-db").unwrap();
        let db_err = safe_remove_temp_file(&paths.db_path, &paths.tmp_dir).unwrap_err();
        assert!(db_err.contains("PATH_PROTECTED_DB"));
        assert!(paths.db_path.exists());

        // 2. 尝试通过 .. 穿越到主库 -> 拒绝且主库完好
        let traversal = paths.tmp_dir.join("..").join("aichat_v2.sqlite");
        let trav_err = safe_remove_temp_file(&traversal, &paths.tmp_dir).unwrap_err();
        assert!(trav_err.contains("PATH_OUT_OF_BOUNDS"));
        assert!(paths.db_path.exists());

        // 3. 尝试清理目录外绝对路径文件 -> 拒绝且外部文件完好
        let outside_file = root.join("outside_secret.txt");
        std::fs::write(&outside_file, b"secret").unwrap();
        let out_err = safe_remove_temp_file(&outside_file, &paths.tmp_dir).unwrap_err();
        assert!(out_err.contains("PATH_OUT_OF_BOUNDS"));
        assert!(outside_file.exists());

        // 4. 尝试清理 tmp/ 内指向外部文件的符号链接 -> 拒绝且目标文件完好
        let link_in_tmp = paths.tmp_dir.join("evil_link.tmp");
        #[cfg(windows)]
        let symlink_res = std::os::windows::fs::symlink_file(&outside_file, &link_in_tmp);
        #[cfg(unix)]
        let symlink_res = std::os::unix::fs::symlink(&outside_file, &link_in_tmp);
        if symlink_res.is_ok() {
            let link_err = safe_remove_temp_file(&link_in_tmp, &paths.tmp_dir).unwrap_err();
            assert!(link_err.contains("PATH_SYMLINK_REJECTED"));
            assert!(outside_file.exists());
            assert!(std::fs::symlink_metadata(&link_in_tmp).is_ok());
            let _ = std::fs::remove_file(&link_in_tmp);
        }

        // 5. 尝试清理 tmp/ 内的假主库文件名 -> 拒绝
        let fake_db_in_tmp = paths.tmp_dir.join("aichat_v2.sqlite-wal");
        std::fs::write(&fake_db_in_tmp, b"wal").unwrap();
        let fake_db_err = safe_remove_temp_file(&fake_db_in_tmp, &paths.tmp_dir).unwrap_err();
        assert!(fake_db_err.contains("PATH_PROTECTED_DB"));
        assert!(fake_db_in_tmp.exists());

        // 6. 清理 tmp/ 内真实常规临时文件 -> 成功删除
        let legit_tmp = paths.tmp_dir.join("up_legit.part");
        std::fs::write(&legit_tmp, b"temp-payload").unwrap();
        safe_remove_temp_file(&legit_tmp, &paths.tmp_dir).unwrap();
        assert!(!legit_tmp.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sweep_stale_part_files_removes_only_regular_part_files_in_tmp() {
        let root = std::env::temp_dir().join(format!("hula_v2_sweep_{}", uuid::Uuid::new_v4()));
        let paths =
            AccountPaths::from_data_root(&root, "http://127.0.0.1:8088", "usr_sweep").unwrap();
        paths.ensure_dirs().unwrap();

        // 应保留的文件：主库、WAL/SHM、attachments 内文件、tmp 内非 .part 文件
        std::fs::write(&paths.db_path, b"db").unwrap();
        let wal = paths.root.join("aichat_v2.sqlite-wal");
        std::fs::write(&wal, b"wal").unwrap();
        let att_file = paths.attachments_dir.join("att_keep.part");
        std::fs::write(&att_file, b"keep-att").unwrap();
        let keep_non_part = paths.tmp_dir.join("up_active.bin");
        std::fs::write(&keep_non_part, b"keep-non-part").unwrap();

        // 应清理的 .part 残留文件
        let stale1 = paths.tmp_dir.join("dl_stale_1.part");
        let stale2 = paths.tmp_dir.join("dl_stale_2.PART");
        std::fs::write(&stale1, b"half").unwrap();
        std::fs::write(&stale2, b"half2").unwrap();

        let removed = sweep_stale_part_files(&paths.tmp_dir);
        assert_eq!(removed, 2);
        assert!(!stale1.exists());
        assert!(!stale2.exists());
        assert!(paths.db_path.exists());
        assert!(wal.exists());
        assert!(att_file.exists());
        assert!(keep_non_part.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
