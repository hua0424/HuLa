use crate::scope::{
    AccountPaths, normalize_deployment_key, resolve_v2_data_root, sweep_stale_part_files,
};
use migration::MigratorTrait;
use sea_orm::{
    ConnectOptions, ConnectionTrait, Database, DatabaseConnection, DbBackend, Statement, Value,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, mpsc, watch};
use tokio::task::JoinHandle;

pub const V2_SESSION_CHANGED_EVENT: &str = "v2-session-changed";
const KV_SESSION_TOKEN_KEY: &str = "session_token";
const MAX_PENDING_CANCELS: usize = 512;
const PENDING_CANCEL_TTL: Duration = Duration::from_secs(60);

struct TransferRegistry {
    active: HashMap<String, watch::Sender<bool>>,
    /// 先于 register_transfer 到达的取消墓碑（按 TTL + 上限有界清理），彻底消除 early-arrival cancel 竞态
    pending_cancels: HashMap<String, Instant>,
}

impl TransferRegistry {
    fn new() -> Self {
        Self {
            active: HashMap::new(),
            pending_cancels: HashMap::new(),
        }
    }

    fn prune_expired(&mut self, now: Instant) {
        self.pending_cancels.retain(|_, created_at| {
            now.saturating_duration_since(*created_at) < PENDING_CANCEL_TTL
        });
        while self.pending_cancels.len() >= MAX_PENDING_CANCELS {
            if let Some(oldest_key) = self
                .pending_cancels
                .iter()
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k.clone())
            {
                self.pending_cancels.remove(&oldest_key);
            } else {
                break;
            }
        }
    }
}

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

struct V2SessionInner {
    epoch: u64,
    binding: Option<V2SessionBinding>,
    ws_handle: Option<V2WsHandle>,
    ws_state: String,
}

pub struct V2SessionManager {
    epoch_atomic: AtomicU64,
    inner: Mutex<V2SessionInner>,
    epoch_tx: watch::Sender<u64>,
    transfers: std::sync::Mutex<TransferRegistry>,
    http_client: reqwest::Client,
    streaming_client: reqwest::Client,
    no_redirect_streaming_client: reqwest::Client,
}

impl std::fmt::Debug for V2SessionManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("V2SessionManager")
            .field("epoch", &self.epoch_atomic.load(Ordering::SeqCst))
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
        let streaming_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化 V2 Streaming HTTP Client 失败: {e}"))?;
        let no_redirect_streaming_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("初始化 V2 No-Redirect Streaming HTTP Client 失败: {e}"))?;
        let (epoch_tx, _) = watch::channel(0_u64);

        Ok(Self {
            epoch_atomic: AtomicU64::new(0),
            inner: Mutex::new(V2SessionInner {
                epoch: 0,
                binding: None,
                ws_handle: None,
                ws_state: "DISCONNECTED".to_string(),
            }),
            epoch_tx,
            transfers: std::sync::Mutex::new(TransferRegistry::new()),
            http_client,
            streaming_client,
            no_redirect_streaming_client,
        })
    }

    pub fn register_transfer(&self, transfer_id: &str) -> watch::Receiver<bool> {
        if let Ok(mut reg) = self.transfers.lock() {
            reg.prune_expired(Instant::now());
            if reg.pending_cancels.remove(transfer_id).is_some() {
                let (_tx, rx) = watch::channel(true);
                return rx;
            }
            let (tx, rx) = watch::channel(false);
            if let Some(prev) = reg.active.insert(transfer_id.to_string(), tx) {
                let _ = prev.send(true);
            }
            return rx;
        }
        let (_tx, rx) = watch::channel(false);
        rx
    }

    pub fn unregister_transfer(&self, transfer_id: &str) {
        if let Ok(mut reg) = self.transfers.lock() {
            reg.active.remove(transfer_id);
        }
    }

    pub fn cancel_transfer(&self, transfer_id: &str) -> bool {
        if transfer_id.trim().is_empty() {
            return false;
        }
        if let Ok(mut reg) = self.transfers.lock() {
            let now = Instant::now();
            reg.prune_expired(now);
            if let Some(tx) = reg.active.remove(transfer_id) {
                let _ = tx.send(true);
                return true;
            }
            reg.pending_cancels.insert(transfer_id.to_string(), now);
            return true;
        }
        false
    }

    pub fn cancel_all_transfers(&self) {
        if let Ok(mut reg) = self.transfers.lock() {
            for (_, tx) in reg.active.drain() {
                let _ = tx.send(true);
            }
            reg.pending_cancels.clear();
        }
    }

    pub async fn wait_transfer_cancelled(rx: &mut watch::Receiver<bool>) {
        loop {
            if *rx.borrow_and_update() {
                return;
            }
            if rx.changed().await.is_err() {
                return;
            }
        }
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http_client
    }

    pub fn streaming_client(&self) -> &reqwest::Client {
        &self.streaming_client
    }

    pub fn no_redirect_streaming_client(&self) -> &reqwest::Client {
        &self.no_redirect_streaming_client
    }

    pub fn subscribe_epoch_cancel(&self) -> watch::Receiver<u64> {
        self.epoch_tx.subscribe()
    }

    pub async fn wait_epoch_cancelled(rx: &mut watch::Receiver<u64>, expected_epoch: u64) {
        loop {
            if *rx.borrow_and_update() != expected_epoch {
                return;
            }
            if rx.changed().await.is_err() {
                return;
            }
        }
    }

    pub fn current_epoch(&self) -> u64 {
        self.epoch_atomic.load(Ordering::SeqCst)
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
        let guard = self.inner.lock().await;
        if guard.epoch != expected_epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: expected={expected_epoch}, current={}",
                guard.epoch
            ));
        }
        let binding = guard.binding.as_ref().ok_or_else(|| {
            format!("SESSION_EPOCH_STALE: no active v2 session (expected={expected_epoch})")
        })?;
        if binding.session_epoch != expected_epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: expected={expected_epoch}, active={}",
                binding.session_epoch
            ));
        }
        Ok(binding.clone())
    }

    /// 只读校验当前活跃会话是否与请求的 (deployment_key, account_id, expected_epoch) 完全一致；
    /// 绝不隐式重激活、修改 token 或递增 epoch。
    pub async fn verify_scope(
        &self,
        deployment_key: &str,
        account_id: &str,
        expected_epoch: u64,
    ) -> Result<(), String> {
        let normalized_deployment = normalize_deployment_key(deployment_key)?;
        let binding = self.get_binding_for_epoch(expected_epoch).await?;
        if binding.deployment_key != normalized_deployment || binding.account_id != account_id {
            return Err(format!(
                "STORAGE_SCOPE_MISMATCH: active=({}, {}), requested=({}, {})",
                binding.deployment_key, binding.account_id, normalized_deployment, account_id
            ));
        }
        Ok(())
    }

    pub async fn snapshot(&self) -> V2SessionSnapshot {
        let guard = self.inner.lock().await;
        let epoch = guard.epoch;
        if let Some(binding) = guard.binding.as_ref() {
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

    /// 在互斥临界区内严格重验 `inner.epoch == expected_epoch` 后绑定 WS 句柄；
    /// 若已切号/登出，立即中止传入句柄并返回 `SESSION_EPOCH_STALE`，绝不覆盖新 epoch 绑定。
    pub async fn bind_ws_for_epoch(
        &self,
        expected_epoch: u64,
        handle: V2WsHandle,
    ) -> Result<(), String> {
        let result = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != expected_epoch || handle.epoch != expected_epoch {
                Err((guard.epoch, handle))
            } else {
                Ok(guard.ws_handle.replace(handle))
            }
        };
        match result {
            Ok(old_handle) => {
                if let Some(prev) = old_handle {
                    prev.abort();
                }
                Ok(())
            }
            Err((current, stale_handle)) => {
                stale_handle.abort();
                Err(format!(
                    "SESSION_EPOCH_STALE: ws bind epoch={expected_epoch} superseded by {current}"
                ))
            }
        }
    }

    /// 兼容调用方：按 handle.epoch 走临界区守卫绑定。
    pub async fn set_ws_handle(&self, handle: V2WsHandle) -> Result<(), String> {
        let epoch = handle.epoch;
        self.bind_ws_for_epoch(epoch, handle).await
    }

    /// 仅当 `inner.epoch == expected_epoch` 时才断开当前 WS；
    /// 迟到的旧 epoch 断开请求在临界区内直接被拒绝，绝不断开新 epoch 的活跃连接。
    pub async fn disconnect_ws_for_epoch(&self, expected_epoch: u64) -> Result<(), String> {
        let old = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != expected_epoch {
                return Err(format!(
                    "SESSION_EPOCH_STALE: ws disconnect epoch={expected_epoch} != current={}",
                    guard.epoch
                ));
            }
            guard.ws_state = "DISCONNECTED".to_string();
            guard.ws_handle.take()
        };
        if let Some(handle) = old {
            handle.abort();
        }
        Ok(())
    }

    pub async fn abort_ws(&self) {
        let old = {
            let mut guard = self.inner.lock().await;
            guard.ws_state = "DISCONNECTED".to_string();
            guard.ws_handle.take()
        };
        if let Some(handle) = old {
            handle.abort();
        }
    }

    pub async fn send_ws_text(&self, expected_epoch: u64, text: String) -> Result<(), String> {
        let guard = self.inner.lock().await;
        if guard.epoch != expected_epoch {
            return Err(format!(
                "SESSION_EPOCH_STALE: expected={expected_epoch}, current={}",
                guard.epoch
            ));
        }
        let handle = guard
            .ws_handle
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

    pub async fn set_ws_state_for_epoch(&self, expected_epoch: u64, state: &str) -> bool {
        let mut guard = self.inner.lock().await;
        if guard.epoch != expected_epoch {
            return false;
        }
        guard.ws_state = state.to_string();
        true
    }

    pub async fn set_ws_state(&self, state: &str) {
        self.inner.lock().await.ws_state = state.to_string();
    }

    pub async fn get_ws_state(&self) -> String {
        self.inner.lock().await.ws_state.clone()
    }

    /// 激活指定部署+账号的隔离会话：
    /// 1) 临界区内递增 sessionEpoch 并广播取消信号；2) 立即中止旧 WS 并显式关闭旧 SQLite；
    /// 3) 打开/迁移新库并强校验 v2_scope_meta；4) 临界区内再次校验 epoch 后发布新绑定。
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
        let scope_segment = paths
            .root
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_string();

        // 临界区内原子递增 epoch、广播取消信号并移出旧绑定与旧 WS
        let (new_epoch, old_binding, old_ws) = {
            let mut guard = self.inner.lock().await;
            guard.epoch += 1;
            let next = guard.epoch;
            self.epoch_atomic.store(next, Ordering::SeqCst);
            self.epoch_tx.send_replace(next);
            self.cancel_all_transfers();
            guard.ws_state = "DISCONNECTED".to_string();
            (next, guard.binding.take(), guard.ws_handle.take())
        };

        if let Some(ws) = old_ws {
            ws.abort();
        }
        if let Some(prev) = old_binding {
            let _ = prev.db.close().await;
        }

        // 在门锁外打开并校验目标账号 SQLite，并清理该账号 tmp/ 中遗留的 .part 临时文件
        let db = open_and_verify_v2_db(&paths, &normalized_deployment, account_id).await?;
        let swept = sweep_stale_part_files(&paths.tmp_dir);
        if swept > 0 {
            tracing::info!(
                swept_parts = swept,
                scope_segment = %scope_segment,
                "[V2Session] swept stale .part files in tmp/"
            );
        }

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

        // 临界区内二次核对 epoch，避免慢打开覆写更新的登录/登出
        let superseded = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != new_epoch {
                Some((guard.epoch, binding.db))
            } else {
                guard.binding = Some(binding);
                None
            }
        };
        if let Some((current, stale_db)) = superseded {
            let _ = stale_db.close().await;
            return Err(format!(
                "SESSION_EPOCH_STALE: activate epoch={new_epoch} superseded by {current}"
            ));
        }

        tracing::info!(
            epoch = new_epoch,
            scope_segment = %scope_segment,
            "[V2Session] activated isolated account scope"
        );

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

    /// 登出 / 401 / 被踢下线时原子失效会话：
    /// - 仅当存在活跃绑定/WS 且（若传入 `expected_epoch`）等于当前 epoch 时才递增 1 次 epoch、广播取消信号、停 WS、擦除 token 并关闭 SQLite；
    /// - 若当前已无有效会话或 `expected_epoch` 已过期，则幂等返回当前权威 epoch，严禁重复递增。
    pub async fn invalidate_for_epoch(
        &self,
        expected_epoch: Option<u64>,
        app_handle: Option<&AppHandle>,
    ) -> u64 {
        let (new_epoch, old_binding, old_ws) = {
            let mut guard = self.inner.lock().await;
            let has_active = guard.binding.is_some() || guard.ws_handle.is_some();
            let epoch_matches = expected_epoch.is_none_or(|exp| guard.epoch == exp);
            if !has_active || !epoch_matches {
                return guard.epoch;
            }
            guard.epoch += 1;
            let next = guard.epoch;
            self.epoch_atomic.store(next, Ordering::SeqCst);
            self.epoch_tx.send_replace(next);
            self.cancel_all_transfers();
            guard.ws_state = "DISCONNECTED".to_string();
            (next, guard.binding.take(), guard.ws_handle.take())
        };

        if let Some(ws) = old_ws {
            ws.abort();
        }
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

        tracing::info!(epoch = new_epoch, "[V2Session] invalidated session");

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

    pub async fn invalidate(&self, app_handle: Option<&AppHandle>) -> u64 {
        self.invalidate_for_epoch(None, app_handle).await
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
    expected_epoch: Option<u64>,
) -> Result<u64, String> {
    Ok(state
        .v2_session
        .invalidate_for_epoch(expected_epoch, Some(&app_handle))
        .await)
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
    use crate::storage;
    use entity::{V2MessageRecord, V2RoomRecord};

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
                parent_room_id: None,
                parent_room_type: None,
                creator_id: None,
                last_mention_seq: None,
                name: "Alice Private".into(),
                avatar_url: None,
                peer_user_id: Some("usr_bob_02".into()),
                owner_id: None,
                member_epoch: "1".into(),
                membership_version: "1".into(),
                join_after_seq: None,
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

    #[tokio::test]
    async fn late_ws_disconnect_and_bind_from_old_epoch_never_affect_new_epoch() {
        let root = unique_temp_root("hula_v2_ws_epoch");
        let mgr = V2SessionManager::new().unwrap();
        let dep = "http://192.168.8.83:8088/api/v2";

        // Epoch 1 激活并绑定 WS 1
        let snap1 = mgr
            .activate_with_root(&root, dep, "usr_ws_1", "sess_1", None, None, None)
            .await
            .unwrap();
        assert_eq!(snap1.session_epoch, 1);
        let (tx1, _rx1) = mpsc::unbounded_channel::<String>();
        let task1 = tokio::spawn(async {
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        mgr.bind_ws_for_epoch(
            1,
            V2WsHandle {
                epoch: 1,
                outbound_tx: tx1,
                task: task1,
            },
        )
        .await
        .unwrap();

        // 切到 Epoch 2 并绑定 WS 2
        let snap2 = mgr
            .activate_with_root(&root, dep, "usr_ws_2", "sess_2", None, None, None)
            .await
            .unwrap();
        assert_eq!(snap2.session_epoch, 2);
        let (tx2, mut rx2) = mpsc::unbounded_channel::<String>();
        let task2 = tokio::spawn(async {
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        mgr.bind_ws_for_epoch(
            2,
            V2WsHandle {
                epoch: 2,
                outbound_tx: tx2,
                task: task2,
            },
        )
        .await
        .unwrap();
        assert!(mgr.set_ws_state_for_epoch(2, "READY").await);

        // 1) 迟到的 disconnect(epoch=1) 必须被拒绝且 WS 2 依然存活可发送
        let disc_err = mgr.disconnect_ws_for_epoch(1).await.unwrap_err();
        assert!(disc_err.starts_with("SESSION_EPOCH_STALE"));
        assert_eq!(mgr.get_ws_state().await, "READY");
        mgr.send_ws_text(2, "hello-epoch-2".into()).await.unwrap();
        assert_eq!(rx2.recv().await.as_deref(), Some("hello-epoch-2"));

        // 2) 迟到的 bind_ws(epoch=1) 必须被拒绝、其任务立刻取消且 WS 2 完好无损
        let (tx_late, _rx_late) = mpsc::unbounded_channel::<String>();
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let cancelled_flag = std::sync::Arc::clone(&cancelled);
        struct DropFlag(std::sync::Arc<std::sync::atomic::AtomicBool>);
        impl Drop for DropFlag {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let task_late = tokio::spawn(async move {
            let _flag = DropFlag(cancelled_flag);
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        tokio::task::yield_now().await;
        let bind_err = mgr
            .bind_ws_for_epoch(
                1,
                V2WsHandle {
                    epoch: 1,
                    outbound_tx: tx_late,
                    task: task_late,
                },
            )
            .await
            .unwrap_err();
        assert!(bind_err.starts_with("SESSION_EPOCH_STALE"));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(cancelled.load(Ordering::SeqCst));

        // WS 2 仍可正常发送，且 disconnect(epoch=2) 才能真正断开
        mgr.send_ws_text(2, "still-alive".into()).await.unwrap();
        assert_eq!(rx2.recv().await.as_deref(), Some("still-alive"));
        mgr.disconnect_ws_for_epoch(2).await.unwrap();
        assert_eq!(mgr.get_ws_state().await, "DISCONNECTED");

        mgr.invalidate(None).await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn verify_scope_rejects_mismatches_without_mutating_token_and_invalidate_is_idempotent() {
        let root = unique_temp_root("hula_v2_r2_b1_b2");
        let mgr = V2SessionManager::new().unwrap();
        let dep = "http://192.168.8.83:8088/api/v2";

        // 1) 未激活状态下 verify_scope 拒绝，且空会话 invalidate 不递增 epoch
        assert!(
            mgr.verify_scope(dep, "usr_a", 0)
                .await
                .unwrap_err()
                .starts_with("SESSION_EPOCH_STALE")
        );
        assert_eq!(mgr.invalidate(None).await, 0);
        assert_eq!(mgr.current_epoch(), 0);

        // 2) 激活会话 epoch=1 后，账号/部署/epoch 失配均被 verify_scope 直接拒绝且 token 完好
        let snap = mgr
            .activate_with_root(
                &root,
                dep,
                "usr_a",
                "sess_1",
                Some("tok_keep_intact".into()),
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(snap.session_epoch, 1);

        assert!(mgr.verify_scope(dep, "usr_a", 1).await.is_ok());
        assert!(
            mgr.verify_scope(dep, "usr_other", 1)
                .await
                .unwrap_err()
                .starts_with("STORAGE_SCOPE_MISMATCH")
        );
        assert!(
            mgr.verify_scope("http://other.example.com/api/v2", "usr_a", 1)
                .await
                .unwrap_err()
                .starts_with("STORAGE_SCOPE_MISMATCH")
        );
        assert!(
            mgr.verify_scope(dep, "usr_a", 99)
                .await
                .unwrap_err()
                .starts_with("SESSION_EPOCH_STALE")
        );
        // 失配校验后活跃会话与 access_token 100% 完好
        let binding_after = mgr.get_binding_for_epoch(1).await.unwrap();
        assert_eq!(
            binding_after.access_token.as_deref(),
            Some("tok_keep_intact")
        );
        assert_eq!(mgr.current_epoch(), 1);

        // 3) 传入过期 expected_epoch 的 invalidate 不生效、不递增
        assert_eq!(mgr.invalidate_for_epoch(Some(99), None).await, 1);
        assert!(mgr.get_binding_for_epoch(1).await.is_ok());

        // 4) 正确 expected_epoch 的 invalidate 精确递增 1 次（1 -> 2），重复调用幂等不再递增
        assert_eq!(mgr.invalidate_for_epoch(Some(1), None).await, 2);
        assert_eq!(mgr.invalidate_for_epoch(Some(1), None).await, 2);
        assert_eq!(mgr.invalidate(None).await, 2);
        assert_eq!(mgr.current_epoch(), 2);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn relocated_v2_migrator_preserves_exact_migration_names() {
        let names: Vec<String> = migration::V2Migrator::migrations()
            .into_iter()
            .map(|m| m.name().to_string())
            .collect();
        assert_eq!(
            names,
            vec![
                "m20261210_000001_v2_init",
                "m20261212_000002_v2_room_join_after_seq",
                "m20261231_000003_v2_room_topic_fields",
            ]
        );
    }

    #[tokio::test]
    async fn relocated_v2_migrator_skips_already_applied_existing_db_and_preserves_data() {
        let root = unique_temp_root("hula_v2_existing_mig");
        let db_file = root.join("aichat_v2.sqlite");
        let db_url = format!(
            "sqlite://{}?mode=rwc",
            db_file.to_string_lossy().replace('\\', "/")
        );
        let db = Database::connect(ConnectOptions::new(db_url))
            .await
            .unwrap();

        // 模拟归位前已存在且已执行过两次迁移的旧库（含 seaql_migrations 与业务数据）
        db.execute_unprepared(
            "CREATE TABLE seaql_migrations (
                version TEXT PRIMARY KEY NOT NULL,
                applied_at INTEGER NOT NULL
            )",
        )
        .await
        .unwrap();
        db.execute_unprepared(
            "INSERT INTO seaql_migrations (version, applied_at) VALUES
                ('m20261210_000001_v2_init', 1765324800),
                ('m20261212_000002_v2_room_join_after_seq', 1765497600)",
        )
        .await
        .unwrap();
        db.execute_unprepared(
            "CREATE TABLE v2_scope_meta (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                deployment_key TEXT NOT NULL,
                account_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE v2_kv_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE v2_rooms (
                room_id TEXT PRIMARY KEY,
                room_type TEXT NOT NULL,
                name TEXT NOT NULL,
                avatar_url TEXT,
                peer_user_id TEXT,
                owner_id TEXT,
                member_epoch TEXT NOT NULL,
                membership_version TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                muted INTEGER NOT NULL DEFAULT 0,
                room_last_seq TEXT NOT NULL DEFAULT '0',
                server_unread_count INTEGER NOT NULL DEFAULT 0,
                preview_json TEXT,
                updated_at TEXT NOT NULL,
                join_after_seq TEXT NOT NULL DEFAULT '0'
            );
            CREATE TABLE v2_messages (
                room_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                seq TEXT NOT NULL,
                seq_num INTEGER NOT NULL,
                sender_id TEXT NOT NULL,
                sender_type TEXT NOT NULL,
                kind TEXT NOT NULL,
                body_json TEXT NOT NULL,
                mentions_json TEXT,
                in_reply_to TEXT,
                client_message_id TEXT,
                committed_at TEXT NOT NULL,
                PRIMARY KEY (room_id, message_id)
            );",
        )
        .await
        .unwrap();

        db.execute_unprepared(
            "INSERT INTO v2_scope_meta (id, deployment_key, account_id, created_at)
             VALUES (1, 'http://192.168.8.83:8088/api/v2', 'usr_legacy_01', '2026-12-12T00:00:00Z');
             INSERT INTO v2_kv_meta (key, value, updated_at)
             VALUES ('session_token', 'tok_existing_user', 1765497600000);",
        )
        .await
        .unwrap();
        db.execute_unprepared(
            "INSERT INTO v2_rooms (
                room_id, room_type, name, avatar_url, peer_user_id, owner_id,
                member_epoch, membership_version, pinned, muted, room_last_seq,
                server_unread_count, preview_json, updated_at, join_after_seq
            ) VALUES (
                'room_existing', 'GROUP', 'Existing Room', NULL, NULL, 'usr_legacy_01',
                '2', '3', 1, 0, '12',
                2, NULL, '2026-12-12T01:00:00.000Z', '5'
            );",
        )
        .await
        .unwrap();
        storage::upsert_messages_db(
            &db,
            &[V2MessageRecord {
                room_id: "room_existing".into(),
                message_id: "msg_existing_1".into(),
                seq: "12".into(),
                sender_id: "usr_legacy_01".into(),
                sender_type: "HUMAN".into(),
                kind: "TEXT".into(),
                body_json: r#"{"text":"persisted before relocation"}"#.into(),
                mentions_json: None,
                in_reply_to: None,
                client_message_id: Some("cm_existing_1".into()),
                committed_at: "2026-12-12T01:00:00.000Z".into(),
            }],
        )
        .await
        .unwrap();

        // 对既有库执行归位后的 V2Migrator::up：应完全跳过已应用迁移，仅增量应用话题字段迁移，且不破坏既有数据
        migration::V2Migrator::up(&db, None).await.unwrap();

        let mig_rows = db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT version, applied_at FROM seaql_migrations ORDER BY version".to_string(),
            ))
            .await
            .unwrap();
        let mig_records: Vec<(String, i64)> = mig_rows
            .into_iter()
            .map(|r| {
                (
                    r.try_get("", "version").unwrap(),
                    r.try_get("", "applied_at").unwrap(),
                )
            })
            .collect();
        assert_eq!(mig_records.len(), 3);
        assert_eq!(
            mig_records[0],
            ("m20261210_000001_v2_init".to_string(), 1765324800_i64)
        );
        assert_eq!(
            mig_records[1],
            (
                "m20261212_000002_v2_room_join_after_seq".to_string(),
                1765497600_i64
            )
        );
        assert_eq!(mig_records[2].0, "m20261231_000003_v2_room_topic_fields");

        assert_eq!(
            storage::get_meta_db(&db, "session_token").await.unwrap(),
            Some("tok_existing_user".to_string())
        );
        let rooms = storage::list_rooms_db(&db).await.unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].room_id, "room_existing");
        assert_eq!(rooms[0].join_after_seq.as_deref(), Some("5"));
        let msgs = storage::list_room_messages_db(&db, "room_existing", None, 20)
            .await
            .unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].message_id, "msg_existing_1");
        assert_eq!(
            msgs[0].body_json,
            r#"{"text":"persisted before relocation"}"#
        );

        let _ = db.close().await;
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn relocated_v2_migrator_initializes_fresh_empty_db_with_8_tables_and_2_migrations() {
        let root = unique_temp_root("hula_v2_fresh_mig");
        let db_file = root.join("aichat_v2.sqlite");
        let db_url = format!(
            "sqlite://{}?mode=rwc",
            db_file.to_string_lossy().replace('\\', "/")
        );
        let db = Database::connect(ConnectOptions::new(db_url))
            .await
            .unwrap();

        migration::V2Migrator::up(&db, None).await.unwrap();

        let table_rows = db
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

        let mig_rows = db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT version FROM seaql_migrations ORDER BY version".to_string(),
            ))
            .await
            .unwrap();
        let mig_names: Vec<String> = mig_rows
            .into_iter()
            .map(|r| r.try_get("", "version").unwrap())
            .collect();
        assert_eq!(
            mig_names,
            vec![
                "m20261210_000001_v2_init",
                "m20261212_000002_v2_room_join_after_seq",
                "m20261231_000003_v2_room_topic_fields",
            ]
        );

        storage::set_meta_db(&db, "relocation_check", "ok")
            .await
            .unwrap();
        assert_eq!(
            storage::get_meta_db(&db, "relocation_check").await.unwrap(),
            Some("ok".to_string())
        );
        storage::upsert_rooms_db(
            &db,
            &[V2RoomRecord {
                room_id: "room_fresh_1".into(),
                room_type: "DIRECT".into(),
                parent_room_id: None,
                parent_room_type: None,
                creator_id: None,
                last_mention_seq: None,
                name: "Fresh Room".into(),
                avatar_url: None,
                peer_user_id: Some("usr_peer".into()),
                owner_id: None,
                member_epoch: "1".into(),
                membership_version: "1".into(),
                join_after_seq: Some("0".into()),
                pinned: false,
                muted: false,
                room_last_seq: "1".into(),
                server_unread_count: 0,
                preview_json: None,
                updated_at: "2026-12-22T05:00:00.000Z".into(),
            }],
        )
        .await
        .unwrap();
        let rooms = storage::list_rooms_db(&db).await.unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].room_id, "room_fresh_1");

        let _ = db.close().await;
        let _ = std::fs::remove_dir_all(&root);
    }
}
