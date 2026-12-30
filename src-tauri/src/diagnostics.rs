#[cfg(debug_assertions)]
use crate::scope::resolve_v2_data_root;
use crate::session::V2SessionManager;
use crate::storage;
use entity::V2RoomRecord;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct V2NativeIsolationSmokeReport {
    pub run_id: String,
    pub fixture_root_rel: String,
    pub account_a_segment: String,
    pub account_b_segment: String,
    pub account_a_db_rel: String,
    pub account_b_db_rel: String,
    pub tables_count: usize,
    pub wal_mode: bool,
    pub isolation_verified: bool,
    pub attachment_isolation_verified: bool,
    pub stale_epoch_rejected: bool,
    pub stale_error_code: String,
    pub fixture_cleaned: bool,
}

struct FixtureDirGuard(PathBuf);

fn remove_dir_all_with_retry(path: &Path) {
    for attempt in 0..8 {
        if !path.exists() {
            return;
        }
        if std::fs::remove_dir_all(path).is_ok() {
            return;
        }
        if attempt < 7 {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
}

impl Drop for FixtureDirGuard {
    fn drop(&mut self) {
        remove_dir_all_with_retry(&self.0);
    }
}

async fn run_smoke_body(
    local_mgr: &V2SessionManager,
    fixture_root: &Path,
    run_id: &str,
    force_error_for_test: bool,
) -> Result<V2NativeIsolationSmokeReport, String> {
    let dep = "https://diag-fixture.invalid/api/v2";
    let acc_a = "diag_alice_01";
    let acc_b = "diag_bob_02";

    // 1. 激活夹具账号 A，校验 WAL 与 8 张 v2_* 表，并写入隔离房间与样例附件
    let snap_a = local_mgr
        .activate_with_root(fixture_root, dep, acc_a, "diag_sess_a1", None, None, None)
        .await?;
    let binding_a = local_mgr
        .get_binding_for_epoch(snap_a.session_epoch)
        .await?;

    let journal_row = binding_a
        .db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "PRAGMA journal_mode;".to_string(),
        ))
        .await
        .map_err(|e| format!("查询 PRAGMA journal_mode 失败: {e}"))?
        .ok_or_else(|| "PRAGMA journal_mode 返回空".to_string())?;
    let journal_mode: String = journal_row
        .try_get_by_index(0)
        .map_err(|e| format!("读取 journal_mode 失败: {e}"))?;
    let wal_mode = journal_mode.eq_ignore_ascii_case("wal");

    let table_rows = binding_a
        .db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'v2_%' ORDER BY name"
                .to_string(),
        ))
        .await
        .map_err(|e| format!("查询 v2_* 表列表失败: {e}"))?;
    let tables_count = table_rows.len();

    storage::upsert_rooms_db(
        &binding_a.db,
        &[V2RoomRecord {
            room_id: "diag_room_a".into(),
            room_type: "DIRECT".into(),
            parent_room_id: None,
            parent_room_type: None,
            creator_id: None,
            last_mention_seq: None,
            name: "Diag Room A".into(),
            avatar_url: None,
            peer_user_id: Some(acc_b.into()),
            owner_id: None,
            member_epoch: "1".into(),
            membership_version: "1".into(),
            join_after_seq: None,
            pinned: false,
            muted: false,
            room_last_seq: "1".into(),
            server_unread_count: 0,
            preview_json: None,
            updated_at: "2026-12-10T00:00:00.000Z".into(),
        }],
    )
    .await?;

    let att_a = binding_a.paths.attachments_dir.join("diag_a.txt");
    std::fs::write(&att_a, b"fixture-account-a")
        .map_err(|e| format!("写入夹具附件 A 失败: {e}"))?;

    if force_error_for_test {
        return Err("FORCED_DIAG_SMOKE_ERROR".into());
    }

    let account_a_db_path = binding_a.paths.db_path.clone();
    let account_a_segment = binding_a
        .paths
        .root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown_a")
        .to_string();
    drop(binding_a);

    // 2. 切号至夹具账号 B：验证旧 epoch 被 SESSION_EPOCH_STALE 拦截、物理路径/房间/附件完全隔离
    let snap_b = local_mgr
        .activate_with_root(fixture_root, dep, acc_b, "diag_sess_b1", None, None, None)
        .await?;
    let stale_err = local_mgr
        .get_binding_for_epoch(snap_a.session_epoch)
        .await
        .err()
        .unwrap_or_default();
    let stale_epoch_rejected = stale_err.starts_with("SESSION_EPOCH_STALE");
    let stale_error_code = if stale_epoch_rejected {
        "SESSION_EPOCH_STALE".to_string()
    } else {
        "UNEXPECTED".to_string()
    };

    let binding_b = local_mgr
        .get_binding_for_epoch(snap_b.session_epoch)
        .await?;
    let rooms_b = storage::list_rooms_db(&binding_b.db).await?;
    let att_b = binding_b.paths.attachments_dir.join("diag_b.txt");
    std::fs::write(&att_b, b"fixture-account-b")
        .map_err(|e| format!("写入夹具附件 B 失败: {e}"))?;
    let b_has_a_attachment = binding_b.paths.attachments_dir.join("diag_a.txt").exists();
    let account_b_db_path = binding_b.paths.db_path.clone();

    let account_b_segment = binding_b
        .paths
        .root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown_b")
        .to_string();
    drop(binding_b);

    // 3. 切回夹具账号 A：验证 A 房间与附件数据完整保留，无 B 污染
    let snap_a2 = local_mgr
        .activate_with_root(fixture_root, dep, acc_a, "diag_sess_a2", None, None, None)
        .await?;
    let binding_a2 = local_mgr
        .get_binding_for_epoch(snap_a2.session_epoch)
        .await?;
    let rooms_a = storage::list_rooms_db(&binding_a2.db).await?;
    let a_has_b_attachment = binding_a2.paths.attachments_dir.join("diag_b.txt").exists();
    let a_keeps_own_attachment = binding_a2.paths.attachments_dir.join("diag_a.txt").exists();
    drop(binding_a2);

    let isolation_verified = account_a_db_path != account_b_db_path
        && rooms_b.is_empty()
        && rooms_a.len() == 1
        && rooms_a[0].room_id == "diag_room_a";
    let attachment_isolation_verified =
        !b_has_a_attachment && !a_has_b_attachment && a_keeps_own_attachment;

    let fixture_root_rel = format!("<APPDATA>/aichat_v2/_diag_fixtures/{run_id}");
    let account_a_db_rel =
        format!("{fixture_root_rel}/accounts/{account_a_segment}/aichat_v2.sqlite");
    let account_b_db_rel =
        format!("{fixture_root_rel}/accounts/{account_b_segment}/aichat_v2.sqlite");

    Ok(V2NativeIsolationSmokeReport {
        run_id: run_id.to_string(),
        fixture_root_rel,
        account_a_segment,
        account_b_segment,
        account_a_db_rel,
        account_b_db_rel,
        tables_count,
        wal_mode,
        isolation_verified,
        attachment_isolation_verified,
        stale_epoch_rejected,
        stale_error_code,
        fixture_cleaned: false,
    })
}

/// 在独立临时夹具目录中执行原生 A -> B -> A 隔离与 stale epoch 烟雾验证；
/// 使用局部 `V2SessionManager`，零触碰全局真实活跃会话，且通过 RAII Guard 保证成功/失败均彻底清理夹具目录。
pub async fn run_isolation_smoke_in_root(
    data_root: &Path,
    force_error_for_test: bool,
) -> Result<V2NativeIsolationSmokeReport, String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    let fixture_root = data_root.join("_diag_fixtures").join(&run_id);
    std::fs::create_dir_all(&fixture_root).map_err(|e| format!("创建诊断夹具目录失败: {e}"))?;

    let guard = FixtureDirGuard(fixture_root.clone());
    let local_mgr = V2SessionManager::new()?;

    let result = run_smoke_body(&local_mgr, &fixture_root, &run_id, force_error_for_test).await;
    // 无论成功还是失败，先显式关闭夹具 SQLite 连接再释放目录（防止 Windows 文件锁残留）
    local_mgr.invalidate(None).await;
    drop(guard);

    let fixture_cleaned = !fixture_root.exists();
    match result {
        Ok(mut report) => {
            report.fixture_cleaned = fixture_cleaned;
            tracing::info!(
                run_id = %report.run_id,
                tables_count = report.tables_count,
                wal_mode = report.wal_mode,
                isolation_verified = report.isolation_verified,
                attachment_isolation_verified = report.attachment_isolation_verified,
                stale_epoch_rejected = report.stale_epoch_rejected,
                stale_error_code = %report.stale_error_code,
                fixture_cleaned = report.fixture_cleaned,
                account_a_db_rel = %report.account_a_db_rel,
                account_b_db_rel = %report.account_b_db_rel,
                "[V2Diag] isolated native smoke completed"
            );
            Ok(report)
        }
        Err(err) => {
            tracing::warn!(
                run_id = %run_id,
                fixture_cleaned = fixture_cleaned,
                "[V2Diag] isolated native smoke aborted and cleaned fixture"
            );
            Err(err)
        }
    }
}

#[cfg(debug_assertions)]
#[tauri::command]
pub async fn v2_diagnostics_run_isolation_smoke(
    app_handle: tauri::AppHandle,
) -> Result<V2NativeIsolationSmokeReport, String> {
    let data_root = resolve_v2_data_root(&app_handle)?;
    run_isolation_smoke_in_root(&data_root, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn smoke_does_not_affect_global_session_and_cleans_fixture_on_success_and_error() {
        let root = std::env::temp_dir().join(format!("hula_v2_diag_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        // 模拟全局真实会话正在运行
        let global_mgr = V2SessionManager::new().unwrap();
        let real_snap = global_mgr
            .activate_with_root(
                &root,
                "https://prod.example.com",
                "real_user_001",
                "real_sess_001",
                Some("real_secret_token".into()),
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(real_snap.session_epoch, 1);

        // 1) 成功路径：产出完整脱敏报告，清理夹具目录，全局真实会话零变动
        let report = run_isolation_smoke_in_root(&root, false).await.unwrap();
        assert_eq!(report.tables_count, 8);
        assert!(report.wal_mode);
        assert!(report.isolation_verified);
        assert!(report.attachment_isolation_verified);
        assert!(report.stale_epoch_rejected);
        assert_eq!(report.stale_error_code, "SESSION_EPOCH_STALE");
        assert!(report.fixture_cleaned);
        assert!(
            report
                .account_a_db_rel
                .starts_with("<APPDATA>/aichat_v2/_diag_fixtures/")
        );
        assert!(!root.join("_diag_fixtures").join(&report.run_id).exists());

        // 全局真实会话保持原 epoch 与账号
        let snap_after = global_mgr.snapshot().await;
        assert!(snap_after.active);
        assert_eq!(snap_after.session_epoch, real_snap.session_epoch);
        assert_eq!(snap_after.account_id.as_deref(), Some("real_user_001"));

        // 2) 失败路径：强制报错后同样彻底清理本次夹具目录，全局真实会话仍完好
        let err = run_isolation_smoke_in_root(&root, true).await.unwrap_err();
        assert_eq!(err, "FORCED_DIAG_SMOKE_ERROR");
        let remaining_fixtures: Vec<_> = std::fs::read_dir(root.join("_diag_fixtures"))
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(
            remaining_fixtures.is_empty(),
            "failed smoke must leave zero fixture directories behind"
        );
        assert_eq!(global_mgr.current_epoch(), real_snap.session_epoch);

        global_mgr.invalidate(None).await;
        let _ = std::fs::remove_dir_all(&root);
    }
}
