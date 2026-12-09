use crate::v2::scope::{AccountPaths, normalize_deployment_key, resolve_v2_data_root};
use migration::MigratorTrait;
use sea_orm::{
    ConnectOptions, ConnectionTrait, Database, DatabaseConnection, DbBackend, Statement, Value,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinHandle;

pub const V2_SESSION_CHANGED_EVENT: &str = "v2-session-changed";
const KV_SESSION_TOKEN_KEY: &str = "session_token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2SessionSnapshot {
    pub active: bool,
    pub session_epoch: u64,
    pub deployment_key: Option<String>,
    pub account_id: Option<String>,
    pub session_id: Option<String>,
    pub api_base_url: Option<String>,
}

pub struct V2WsHandle {
    pub epoch: u64,
    pub outbound_tx: mpsc::UnboundedSender<String>,
    pub task: JoinHandle<()>,
}

impl V2WsHandle {
    pub fn abort(self) {
        self.task.abort();
        drop(self.outbound_tx);
    }
}

#[derive(Clone)]
pub struct V2SessionBinding {
    pub deployment_key: String,
    pub account_id: String,
    pub session_id: String,
    pub session_epoch: u64,
    pub api_base_url: String,
    pub access_token: Option<String>,
    pub paths: AccountPaths,
    pub db: DatabaseConnection,
}

impl std::fmt::Debug for V2SessionBinding {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("V2SessionBinding")
            .field("deployment_key", &self.deployment_key)
            .field("account_id", &self.account_id)
            .field("session_id", &self.session_id)
            .field("session_epoch", &self.session_epoch)
            .field("api_base_url", &self.api_base_url)
            .field("has_token", &self.access_token.is_some())
            .field("paths", &self.paths)
            .finish()
    }
}

pub struct V2SessionManager {
    epoch: AtomicU64,
    slot: Mutex<Option<V2SessionBinding>>,
    ws_handle: Mutex<Option<V2WsHandle>>,
    ws_state: Mutex<String>,
    http_client: reqwest::Client,
}

impl std::fmt::Debug for V2SessionManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("V2SessionManager")
            .field("epoch", &self.epoch.load(Ordering::SeqCst))
            .finish()
    }
}

impl V2SessionManager {
    pub fn new() -> Result<Self, String> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("初始化 V2 HTTP Client 失败: {e}"))?;

        Ok(Self {
            epoch: AtomicU64::new(0),
            slot: Mutex::new(None),
            ws_handle: Mutex::new(None),
            ws_state: Mutex::new("DISCONNECTED".to_string()),
            http_client,
        })
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http_client
    }

    pub fn current_epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    pub fn require_epoch(&self, expected_epoch: u64) -> Result<(), String> {
        let current = self.current_epoch();
        if expected_epoch != current {
            return Err(format!(
                "SESSION_EPOCH_STALE: expected={expected_epoch}, current={current}"
            ));
        }
        Ok(())
    }

    pub async fn get_binding_for_epoch(
        &self,
        expected_epoch: u64,
    ) -> Result<V2SessionBinding, String> {
        self.require_epoch(expected_epoch)?;
        let guard = self.slot.lock().await;
        let binding = guard.as_ref().ok_or_else(|| {
            format!("SESSION_EPOCH_STALE: no active v2 session (expected={expected_epoch})")
        })?;
        if binding.session_epoch != expected_epoch || self.current_epoch() != expected_epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: expected={expected_epoch}, active={}",
                binding.session_epoch
            ));
        }
        Ok(binding.clone())
    }

    pub async fn snapshot(&self) -> V2SessionSnapshot {
        let epoch = self.current_epoch();
        let guard = self.slot.lock().await;
        if let Some(binding) = guard.as_ref() {
            V2SessionSnapshot {
                active: true,
                session_epoch: epoch,
                deployment_key: Some(binding.deployment_key.clone()),
                account_id: Some(binding.account_id.clone()),
                session_id: Some(binding.session_id.clone()),
                api_base_url: Some(binding.api_base_url.clone()),
            }
        } else {
            V2SessionSnapshot {
                active: false,
                session_epoch: epoch,
                deployment_key: None,
                account_id: None,
                session_id: None,
                api_base_url: None,
            }
        }
    }

    pub async fn set_ws_handle(&self, handle: V2WsHandle) -> Result<(), String> {
        let handle_epoch = handle.epoch;
        if self.current_epoch() != handle_epoch {
            handle.abort();
            return Err(format!(
                "SESSION_EPOCH_STALE: ws handle epoch={handle_epoch} superseded by {}",
                self.current_epoch()
            ));
        }
        let old = {
            let mut guard = self.ws_handle.lock().await;
            guard.replace(handle)
        };
        if let Some(prev) = old {
            prev.abort();
        }
        Ok(())
    }

    pub async fn abort_ws(&self) {
        let old = {
            let mut guard = self.ws_handle.lock().await;
            guard.take()
        };
        if let Some(handle) = old {
            handle.abort();
        }
        *self.ws_state.lock().await = "DISCONNECTED".to_string();
    }

    pub async fn send_ws_text(&self, expected_epoch: u64, text: String) -> Result<(), String> {
        self.require_epoch(expected_epoch)?;
        let guard = self.ws_handle.lock().await;
        let handle = guard
            .as_ref()
            .ok_or_else(|| "WS_NOT_CONNECTED: 当前无活跃 WS 连接".to_string())?;
        if handle.epoch != expected_epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: ws epoch={} != expected={expected_epoch}",
                handle.epoch
            ));
        }
        handle
            .outbound_tx
            .send(text)
            .map_err(|_| "WS_SEND_FAILED: 发送通道已关闭".to_string())
    }

    pub async fn set_ws_state(&self, state: &str) {
        *self.ws_state.lock().await = state.to_string();
    }

    pub async fn get_ws_state(&self) -> String {
        self.ws_state.lock().await.clone()
    }

    /// 激活指定部署+账号的隔离会话：
    /// 1) 递增 sessionEpoch；2) 立即中止旧 WS 并显式关闭旧 SQLite；
    /// 3) 打开/迁移新库并强校验 v2_scope_meta；4) 再次校验 epoch 后发布新绑定。
    pub async fn activate_with_root(
        &self,
        data_root: &Path,
        deployment_key: &str,
        account_id: &str,
        session_id: &str,
        access_token: Option<String>,
        api_base_url: Option<String>,
        app_handle: Option<&AppHandle>,
    ) -> Result<V2SessionSnapshot, String> {
        let normalized_deployment = normalize_deployment_key(deployment_key)?;
        let resolved_api_base = match api_base_url {
            Some(url) if !url.trim().is_empty() => normalize_deployment_key(&url)?,
            _ => normalized_deployment.clone(),
        };
        let paths = AccountPaths::from_data_root(data_root, &normalized_deployment, account_id)?;

        // 同步递增 epoch 并先将旧槽与旧 WS 移出短锁
        let new_epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let old_binding = {
            let mut guard = self.slot.lock().await;
            guard.take()
        };
        self.abort_ws().await;

        if let Some(prev) = old_binding {
            let _ = prev.db.close().await;
        }

        // 在门锁外打开并校验目标账号 SQLite
        let db = open_and_verify_v2_db(&paths, &normalized_deployment, account_id).await?;

        if let Some(token) = access_token.as_ref() {
            // shortcut: SQLite token plaintext, upgrade to OS keyring/Android Keystore when hardening
            let now_ms = chrono::Utc::now().timestamp_millis();
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO v2_kv_meta (key, value, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                vec![
                    Value::from(KV_SESSION_TOKEN_KEY),
                    Value::from(token.clone()),
                    Value::from(now_ms),
                ],
            ))
            .await
            .map_err(|e| format!("写入 v2 session_token 失败: {e}"))?;
        }

        // 发布前二次核对 epoch，避免慢打开覆写更新的登录/登出
        if self.current_epoch() != new_epoch {
            let _ = db.close().await;
            return Err(format!(
                "SESSION_EPOCH_STALE: activate epoch={new_epoch} superseded by {}",
                self.current_epoch()
            ));
        }

        let binding = V2SessionBinding {
            deployment_key: normalized_deployment.clone(),
            account_id: account_id.to_string(),
            session_id: session_id.to_string(),
            session_epoch: new_epoch,
            api_base_url: resolved_api_base.clone(),
            access_token,
            paths,
            db,
        };

        {
            let mut guard = self.slot.lock().await;
            *guard = Some(binding);
        }

        let snapshot = V2SessionSnapshot {
            active: true,
            session_epoch: new_epoch,
            deployment_key: Some(normalized_deployment),
            account_id: Some(account_id.to_string()),
            session_id: Some(session_id.to_string()),
            api_base_url: Some(resolved_api_base),
        };

        if let Some(app) = app_handle {
            let _ = app.emit(V2_SESSION_CHANGED_EVENT, &snapshot);
        }

        Ok(snapshot)
    }

    /// 登出 / 401 / 被踢下线时原子失效会话：递增 epoch、停 WS、物理擦除 token 并显式 close SQLite。
    pub async fn invalidate(&self, app_handle: Option<&AppHandle>) -> u64 {
        let new_epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let old_binding = {
            let mut guard = self.slot.lock().await;
            guard.take()
        };
        self.abort_ws().await;

        if let Some(prev) = old_binding {
            let _ = prev
                .db
                .execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "DELETE FROM v2_kv_meta WHERE key = ?",
                    vec![Value::from(KV_SESSION_TOKEN_KEY)],
                ))
                .await;
            let _ = prev.db.close().await;
        }

        let snapshot = V2SessionSnapshot {
            active: false,
            session_epoch: new_epoch,
            deployment_key: None,
            account_id: None,
            session_id: None,
            api_base_url: None,
        };
        if let Some(app) = app_handle {
            let _ = app.emit(V2_SESSION_CHANGED_EVENT, &snapshot);
        }
        new_epoch
    }
}

pub async fn open_and_verify_v2_db(
    paths: &AccountPaths,
    deployment_key: &str,
    account_id: &str,
) -> Result<DatabaseConnection, String> {
    paths.ensure_dirs()?;

    let normalized_path = paths.db_path.to_string_lossy().replace('\\', "/");
    let db_url = format!("sqlite://{normalized_path}?mode=rwc");
    let mut opt = ConnectOptions::new(db_url);
    opt.max_connections(5)
        .min_connections(1)
        .connect_timeout(Duration::from_secs(10))
        .sqlx_logging(false);

    let db = Database::connect(opt)
        .await
        .map_err(|e| format!("打开 v2 SQLite 失败 ({}): {e}", paths.db_path.display()))?;

    for pragma in [
        "PRAGMA journal_mode = WAL;",
        "PRAGMA synchronous = NORMAL;",
        "PRAGMA foreign_keys = ON;",
        "PRAGMA busy_timeout = 5000;",
    ] {
        if let Err(e) = db.execute_unprepared(pragma).await {
            let _ = db.close().await;
            return Err(format!("设置 SQLite PRAGMA 失败 ({pragma}): {e}"));
        }
    }

    if let Err(e) = migration::V2Migrator::up(&db, None).await {
        let _ = db.close().await;
        return Err(format!("执行 V2Migrator 迁移失败: {e}"));
    }

    let existing = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT deployment_key, account_id FROM v2_scope_meta WHERE id = 1".to_string(),
        ))
        .await
        .map_err(|e| format!("查询 v2_scope_meta 失败: {e}"))?;

    match existing {
        Some(row) => {
            let stored_deployment: String = row
                .try_get("", "deployment_key")
                .map_err(|e| format!("读取 v2_scope_meta.deployment_key 失败: {e}"))?;
            let stored_account: String = row
                .try_get("", "account_id")
                .map_err(|e| format!("读取 v2_scope_meta.account_id 失败: {e}"))?;
            if stored_deployment != deployment_key || stored_account != account_id {
                let _ = db.close().await;
                return Err(format!(
                    "SCOPE_COLLISION: database belongs to ({stored_deployment}, {stored_account}), refused to open for ({deployment_key}, {account_id})"
                ));
            }
        }
        None => {
            let now = chrono::Utc::now().to_rfc3339();
            if let Err(e) = db
                .execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "INSERT INTO v2_scope_meta (id, deployment_key, account_id, created_at) VALUES (1, ?, ?, ?)",
                    vec![
                        Value::from(deployment_key.to_string()),
                        Value::from(account_id.to_string()),
                        Value::from(now),
                    ],
                ))
                .await
            {
                let _ = db.close().await;
                return Err(format!("写入 v2_scope_meta 失败: {e}"));
            }
        }
    }

    Ok(db)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct V2ActivateSessionInput {
    pub deployment_key: String,
    pub account_id: String,
    pub session_id: String,
    pub access_token: Option<String>,
    pub api_base_url: Option<String>,
}

#[tauri::command]
pub async fn v2_session_activate(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
    input: V2ActivateSessionInput,
) -> Result<V2SessionSnapshot, String> {
    let data_root = resolve_v2_data_root(&app_handle)?;
    state
        .v2_session
        .activate_with_root(
            &data_root,
            &input.deployment_key,
            &input.account_id,
            &input.session_id,
            input.access_token,
            input.api_base_url,
            Some(&app_handle),
        )
        .await
}

#[tauri::command]
pub async fn v2_session_invalidate(
    app_handle: AppHandle,
    state: State<'_, crate::AppData>,
) -> Result<u64, String> {
    Ok(state.v2_session.invalidate(Some(&app_handle)).await)
}

#[tauri::command]
pub async fn v2_session_get_state(
    state: State<'_, crate::AppData>,
) -> Result<V2SessionSnapshot, String> {
    Ok(state.v2_session.snapshot().await)
}

#[tauri::command]
pub async fn v2_session_get_access_token(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<Option<String>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    Ok(binding.access_token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2::storage;
    use entity::v2::V2RoomRecord;

    fn unique_temp_root(prefix: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn migrates_8_tables_sets_wal_and_isolates_accounts_a_to_b_to_a() {
        let root = unique_temp_root("hula_v2_iso");
        let mgr = V2SessionManager::new().unwrap();
        let dep = "http://192.168.8.83:8088/api/v2";

        let snap_a = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_alice_non_numeric",
                "sess_a1",
                Some("tok_a".into()),
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(snap_a.session_epoch, 1);

        let binding_a = mgr
            .get_binding_for_epoch(snap_a.session_epoch)
            .await
            .unwrap();
        // 验证 WAL 模式与 8 张表全部就绪
        let journal_row = binding_a
            .db
            .query_one(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA journal_mode;".to_string(),
            ))
            .await
            .unwrap()
            .unwrap();
        let journal_mode: String = journal_row.try_get_by_index(0).unwrap();
        assert_eq!(journal_mode.to_lowercase(), "wal");

        let table_rows = binding_a
            .db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name"
                    .to_string(),
            ))
            .await
            .unwrap();
        let table_names: Vec<String> = table_rows
            .into_iter()
            .map(|r| r.try_get("", "name").unwrap())
            .collect();
        assert_eq!(
            table_names,
            vec![
                "v2_attachments_local",
                "v2_contacts",
                "v2_kv_meta",
                "v2_messages",
                "v2_outbox",
                "v2_read_positions",
                "v2_rooms",
                "v2_scope_meta",
            ]
        );

        storage::upsert_rooms_db(
            &binding_a.db,
            &[V2RoomRecord {
                room_id: "room_a1".into(),
                room_type: "DIRECT".into(),
                name: "Alice Private".into(),
                avatar_url: None,
                peer_user_id: Some("usr_bob_02".into()),
                owner_id: None,
                member_epoch: "1".into(),
                membership_version: "1".into(),
                pinned: false,
                muted: false,
                room_last_seq: "10".into(),
                server_unread_count: 1,
                preview_json: None,
                updated_at: "2026-12-10T01:00:00.000Z".into(),
            }],
        )
        .await
        .unwrap();

        // 切号至账号 B：递增 epoch、显式关闭旧库、物理目录不同
        let snap_b = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_bob_02",
                "sess_b1",
                Some("tok_b".into()),
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(snap_b.session_epoch, 2);

        // 旧 epoch A 必须被 SESSION_EPOCH_STALE 拦截
        let stale_err = mgr
            .get_binding_for_epoch(snap_a.session_epoch)
            .await
            .unwrap_err();
        assert!(stale_err.starts_with("SESSION_EPOCH_STALE"));

        let binding_b = mgr
            .get_binding_for_epoch(snap_b.session_epoch)
            .await
            .unwrap();
        assert_ne!(binding_a.paths.db_path, binding_b.paths.db_path);
        assert!(
            storage::list_rooms_db(&binding_b.db)
                .await
                .unwrap()
                .is_empty()
        );

        // 切回账号 A：原隔离库数据完整恢复
        let snap_a2 = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_alice_non_numeric",
                "sess_a2",
                Some("tok_a2".into()),
                None,
                None,
            )
            .await
            .unwrap();
        let binding_a2 = mgr
            .get_binding_for_epoch(snap_a2.session_epoch)
            .await
            .unwrap();
        let rooms_a = storage::list_rooms_db(&binding_a2.db).await.unwrap();
        assert_eq!(rooms_a.len(), 1);
        assert_eq!(rooms_a[0].room_id, "room_a1");

        // 登出后失效：token 被擦除且旧 epoch 拒绝
        let next_epoch = mgr.invalidate(None).await;
        assert_eq!(next_epoch, snap_a2.session_epoch + 1);
        assert!(
            mgr.get_binding_for_epoch(snap_a2.session_epoch)
                .await
                .is_err()
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn refuses_to_open_on_scope_meta_collision_without_overwriting() {
        let root = unique_temp_root("hula_v2_collision");
        let dep = "http://192.168.8.83:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_original").unwrap();

        let db = open_and_verify_v2_db(&paths, dep, "usr_original")
            .await
            .unwrap();
        storage::set_meta_db(&db, "sentinel", "keep-me")
            .await
            .unwrap();
        db.close().await.unwrap();

        // 故意用同一物理路径但不同 account_id 打开，必须拒绝且不破坏原数据
        let err = open_and_verify_v2_db(&paths, dep, "usr_intruder")
            .await
            .unwrap_err();
        assert!(err.starts_with("SCOPE_COLLISION"));

        // 原归属重新打开，数据完整保留
        let db2 = open_and_verify_v2_db(&paths, dep, "usr_original")
            .await
            .unwrap();
        assert_eq!(
            storage::get_meta_db(&db2, "sentinel")
                .await
                .unwrap()
                .as_deref(),
            Some("keep-me")
        );
        db2.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }
}
