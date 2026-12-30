use crate::scope::{AccountPaths, validate_path_within_dir};
use entity::{
    V2AttachmentRecord, V2ContactRecord, V2MessageRecord, V2OutboxRecord, V2ReadPositionRecord,
    V2RoomRecord,
};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait, Value};
use serde::Deserialize;
use std::path::Path;
use tauri::State;

fn parse_seq_num(seq: &str) -> Result<i64, String> {
    seq.trim()
        .parse::<i64>()
        .map_err(|_| format!("无效的 seq 整数: {seq}"))
}

fn parse_unsigned_seq(seq: &str) -> Result<u128, String> {
    let trimmed = seq.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("无效的无符号 seq 整数: {seq}"));
    }
    trimmed
        .parse::<u128>()
        .map_err(|_| format!("无效的无符号 seq 整数: {seq}"))
}

fn normalize_join_after_seq(raw: Option<&str>) -> Result<String, String> {
    match raw {
        Some(val) if !val.trim().is_empty() => Ok(parse_unsigned_seq(val)?.to_string()),
        _ => Ok("0".to_string()),
    }
}

pub async fn upsert_rooms_db(
    db: &DatabaseConnection,
    rooms: &[V2RoomRecord],
) -> Result<(), String> {
    if rooms.is_empty() {
        return Ok(());
    }
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    for room in rooms {
        let join_after_seq = normalize_join_after_seq(room.join_after_seq.as_deref())?;
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO v2_rooms (
                room_id, room_type, parent_room_id, parent_room_type, creator_id, last_mention_seq,
                name, avatar_url, peer_user_id, owner_id,
                member_epoch, membership_version, join_after_seq, pinned, muted, room_last_seq,
                server_unread_count, preview_json, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(room_id) DO UPDATE SET
                room_type = excluded.room_type,
                parent_room_id = excluded.parent_room_id,
                parent_room_type = excluded.parent_room_type,
                creator_id = excluded.creator_id,
                last_mention_seq = excluded.last_mention_seq,
                name = excluded.name,
                avatar_url = excluded.avatar_url,
                peer_user_id = excluded.peer_user_id,
                owner_id = excluded.owner_id,
                member_epoch = excluded.member_epoch,
                membership_version = excluded.membership_version,
                join_after_seq = excluded.join_after_seq,
                pinned = excluded.pinned,
                muted = excluded.muted,
                room_last_seq = excluded.room_last_seq,
                server_unread_count = excluded.server_unread_count,
                preview_json = excluded.preview_json,
                updated_at = excluded.updated_at",
            vec![
                Value::from(room.room_id.clone()),
                Value::from(room.room_type.clone()),
                Value::from(room.parent_room_id.clone()),
                Value::from(room.parent_room_type.clone()),
                Value::from(room.creator_id.clone()),
                Value::from(room.last_mention_seq.clone()),
                Value::from(room.name.clone()),
                Value::from(room.avatar_url.clone()),
                Value::from(room.peer_user_id.clone()),
                Value::from(room.owner_id.clone()),
                Value::from(room.member_epoch.clone()),
                Value::from(room.membership_version.clone()),
                Value::from(join_after_seq),
                Value::from(if room.pinned { 1_i32 } else { 0_i32 }),
                Value::from(if room.muted { 1_i32 } else { 0_i32 }),
                Value::from(room.room_last_seq.clone()),
                Value::from(room.server_unread_count),
                Value::from(room.preview_json.clone()),
                Value::from(room.updated_at.clone()),
            ],
        ))
        .await
        .map_err(|e| format!("upsert v2_rooms 失败: {e}"))?;
    }
    tx.commit().await.map_err(|e| format!("提交事务失败: {e}"))
}

pub async fn list_rooms_db(db: &DatabaseConnection) -> Result<Vec<V2RoomRecord>, String> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT room_id, room_type, parent_room_id, parent_room_type, creator_id, last_mention_seq,
                    name, avatar_url, peer_user_id, owner_id,
                    member_epoch, membership_version, join_after_seq, pinned, muted, room_last_seq,
                    server_unread_count, preview_json, updated_at
             FROM v2_rooms
             ORDER BY pinned DESC, updated_at DESC, room_id ASC"
                .to_string(),
        ))
        .await
        .map_err(|e| format!("查询 v2_rooms 失败: {e}"))?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let pinned: i32 = row.try_get("", "pinned").unwrap_or(0);
        let muted: i32 = row.try_get("", "muted").unwrap_or(0);
        let join_after_seq: String = row
            .try_get("", "join_after_seq")
            .unwrap_or_else(|_| "0".to_string());
        out.push(V2RoomRecord {
            room_id: row.try_get("", "room_id").map_err(|e| e.to_string())?,
            room_type: row.try_get("", "room_type").map_err(|e| e.to_string())?,
            parent_room_id: row.try_get("", "parent_room_id").unwrap_or(None),
            parent_room_type: row.try_get("", "parent_room_type").unwrap_or(None),
            creator_id: row.try_get("", "creator_id").unwrap_or(None),
            last_mention_seq: row.try_get("", "last_mention_seq").unwrap_or(None),
            name: row.try_get("", "name").map_err(|e| e.to_string())?,
            avatar_url: row.try_get("", "avatar_url").map_err(|e| e.to_string())?,
            peer_user_id: row.try_get("", "peer_user_id").map_err(|e| e.to_string())?,
            owner_id: row.try_get("", "owner_id").map_err(|e| e.to_string())?,
            member_epoch: row.try_get("", "member_epoch").map_err(|e| e.to_string())?,
            membership_version: row
                .try_get("", "membership_version")
                .map_err(|e| e.to_string())?,
            join_after_seq: Some(join_after_seq),
            pinned: pinned != 0,
            muted: muted != 0,
            room_last_seq: row
                .try_get("", "room_last_seq")
                .map_err(|e| e.to_string())?,
            server_unread_count: row
                .try_get("", "server_unread_count")
                .map_err(|e| e.to_string())?,
            preview_json: row.try_get("", "preview_json").map_err(|e| e.to_string())?,
            updated_at: row.try_get("", "updated_at").map_err(|e| e.to_string())?,
        });
    }
    Ok(out)
}

pub async fn delete_room_db_with_paths(
    db: &DatabaseConnection,
    room_id: &str,
    paths: Option<&AccountPaths>,
) -> Result<(), String> {
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;

    let att_rows = tx
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT DISTINCT local_rel_path FROM v2_attachments_local WHERE room_id = ? AND local_rel_path != ''",
            vec![Value::from(room_id.to_string())],
        ))
        .await
        .map_err(|e| format!("查询房间附件索引失败: {e}"))?;

    let mut candidate_rel_paths = Vec::with_capacity(att_rows.len());
    for row in att_rows {
        if let Ok(rel) = row.try_get::<String>("", "local_rel_path") {
            let trimmed = rel.trim();
            if !trimmed.is_empty() {
                candidate_rel_paths.push(trimmed.to_string());
            }
        }
    }

    for (table, sql) in [
        ("v2_rooms", "DELETE FROM v2_rooms WHERE room_id = ?"),
        ("v2_messages", "DELETE FROM v2_messages WHERE room_id = ?"),
        (
            "v2_read_positions",
            "DELETE FROM v2_read_positions WHERE room_id = ?",
        ),
        ("v2_outbox", "DELETE FROM v2_outbox WHERE room_id = ?"),
        (
            "v2_attachments_local",
            "DELETE FROM v2_attachments_local WHERE room_id = ?",
        ),
    ] {
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            vec![Value::from(room_id.to_string())],
        ))
        .await
        .map_err(|e| format!("删除 {table} 失败: {e}"))?;
    }

    let mut unreferenced_rel_paths = Vec::new();
    for rel in candidate_rel_paths {
        let count_row = tx
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(1) AS cnt FROM v2_attachments_local WHERE local_rel_path = ?",
                vec![Value::from(rel.clone())],
            ))
            .await
            .map_err(|e| format!("校验附件引用计数失败: {e}"))?;
        let remaining: i64 = count_row
            .and_then(|r| r.try_get("", "cnt").ok())
            .unwrap_or(0);
        if remaining == 0 {
            unreferenced_rel_paths.push(rel);
        }
    }

    tx.commit()
        .await
        .map_err(|e| format!("提交事务失败: {e}"))?;

    if let Some(account_paths) = paths {
        for rel in unreferenced_rel_paths {
            let rel_path = Path::new(&rel);
            if rel_path.is_absolute()
                || rel.starts_with(r"\\")
                || rel.starts_with("//")
                || rel_path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                continue;
            }
            let abs = account_paths.root.join(rel_path);
            if let Ok(canonical) = validate_path_within_dir(&abs, &account_paths.attachments_dir) {
                let _ = std::fs::remove_file(&canonical);
            }
        }
    }
    Ok(())
}

pub async fn delete_room_db(db: &DatabaseConnection, room_id: &str) -> Result<(), String> {
    delete_room_db_with_paths(db, room_id, None).await
}

pub async fn delete_room_messages_up_to_seq_db(
    db: &DatabaseConnection,
    room_id: &str,
    max_seq_inclusive: &str,
) -> Result<(), String> {
    let max_seq = parse_unsigned_seq(max_seq_inclusive)?;
    let max_seq_num = i64::try_from(max_seq).unwrap_or(i64::MAX);
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM v2_messages WHERE room_id = ? AND seq_num <= ?",
        vec![Value::from(room_id.to_string()), Value::from(max_seq_num)],
    ))
    .await
    .map_err(|e| format!("按 join_after_seq 清理 v2_messages 失败: {e}"))?;
    Ok(())
}

pub async fn upsert_messages_db(
    db: &DatabaseConnection,
    messages: &[V2MessageRecord],
) -> Result<(), String> {
    if messages.is_empty() {
        return Ok(());
    }
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    for msg in messages {
        let seq_num = parse_seq_num(&msg.seq)?;
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO v2_messages (
                room_id, message_id, seq, seq_num, sender_id, sender_type,
                kind, body_json, mentions_json, in_reply_to, client_message_id, committed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(room_id, message_id) DO UPDATE SET
                seq = excluded.seq,
                seq_num = excluded.seq_num,
                sender_id = excluded.sender_id,
                sender_type = excluded.sender_type,
                kind = excluded.kind,
                body_json = excluded.body_json,
                mentions_json = excluded.mentions_json,
                in_reply_to = excluded.in_reply_to,
                client_message_id = excluded.client_message_id,
                committed_at = excluded.committed_at",
            vec![
                Value::from(msg.room_id.clone()),
                Value::from(msg.message_id.clone()),
                Value::from(msg.seq.clone()),
                Value::from(seq_num),
                Value::from(msg.sender_id.clone()),
                Value::from(msg.sender_type.clone()),
                Value::from(msg.kind.clone()),
                Value::from(msg.body_json.clone()),
                Value::from(msg.mentions_json.clone()),
                Value::from(msg.in_reply_to.clone()),
                Value::from(msg.client_message_id.clone()),
                Value::from(msg.committed_at.clone()),
            ],
        ))
        .await
        .map_err(|e| format!("upsert v2_messages 失败: {e}"))?;
    }
    tx.commit().await.map_err(|e| format!("提交事务失败: {e}"))
}

pub async fn list_room_messages_db(
    db: &DatabaseConnection,
    room_id: &str,
    before_seq: Option<&str>,
    limit: i64,
) -> Result<Vec<V2MessageRecord>, String> {
    if limit <= 0 {
        return Ok(Vec::new());
    }
    let stmt = match before_seq {
        Some(before) if !before.trim().is_empty() => {
            let before_num = parse_seq_num(before)?;
            Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT room_id, message_id, seq, sender_id, sender_type, kind,
                        body_json, mentions_json, in_reply_to, client_message_id, committed_at
                 FROM v2_messages
                 WHERE room_id = ? AND seq_num < ?
                 ORDER BY seq_num DESC, message_id DESC
                 LIMIT ?",
                vec![
                    Value::from(room_id.to_string()),
                    Value::from(before_num),
                    Value::from(limit),
                ],
            )
        }
        _ => Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT room_id, message_id, seq, sender_id, sender_type, kind,
                    body_json, mentions_json, in_reply_to, client_message_id, committed_at
             FROM v2_messages
             WHERE room_id = ?
             ORDER BY seq_num DESC, message_id DESC
             LIMIT ?",
            vec![Value::from(room_id.to_string()), Value::from(limit)],
        ),
    };

    let rows = db
        .query_all(stmt)
        .await
        .map_err(|e| format!("查询 v2_messages 失败: {e}"))?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(V2MessageRecord {
            room_id: row.try_get("", "room_id").map_err(|e| e.to_string())?,
            message_id: row.try_get("", "message_id").map_err(|e| e.to_string())?,
            seq: row.try_get("", "seq").map_err(|e| e.to_string())?,
            sender_id: row.try_get("", "sender_id").map_err(|e| e.to_string())?,
            sender_type: row.try_get("", "sender_type").map_err(|e| e.to_string())?,
            kind: row.try_get("", "kind").map_err(|e| e.to_string())?,
            body_json: row.try_get("", "body_json").map_err(|e| e.to_string())?,
            mentions_json: row
                .try_get("", "mentions_json")
                .map_err(|e| e.to_string())?,
            in_reply_to: row.try_get("", "in_reply_to").map_err(|e| e.to_string())?,
            client_message_id: row
                .try_get("", "client_message_id")
                .map_err(|e| e.to_string())?,
            committed_at: row.try_get("", "committed_at").map_err(|e| e.to_string())?,
        });
    }
    out.reverse();
    Ok(out)
}

pub async fn put_outbox_item_db(
    db: &DatabaseConnection,
    item: &V2OutboxRecord,
) -> Result<(), String> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO v2_outbox (
            client_message_id, room_id, member_epoch, kind, body_json,
            mentions_json, in_reply_to, status, error_code, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(client_message_id) DO UPDATE SET
            room_id = excluded.room_id,
            member_epoch = excluded.member_epoch,
            kind = excluded.kind,
            body_json = excluded.body_json,
            mentions_json = excluded.mentions_json,
            in_reply_to = excluded.in_reply_to,
            status = excluded.status,
            error_code = excluded.error_code,
            created_at = excluded.created_at",
        vec![
            Value::from(item.client_message_id.clone()),
            Value::from(item.room_id.clone()),
            Value::from(item.member_epoch.clone()),
            Value::from(item.kind.clone()),
            Value::from(item.body_json.clone()),
            Value::from(item.mentions_json.clone()),
            Value::from(item.in_reply_to.clone()),
            Value::from(item.status.clone()),
            Value::from(item.error_code.clone()),
            Value::from(item.created_at),
        ],
    ))
    .await
    .map_err(|e| format!("写入 v2_outbox 失败: {e}"))?;
    Ok(())
}

pub async fn remove_outbox_item_db(
    db: &DatabaseConnection,
    client_message_id: &str,
) -> Result<(), String> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM v2_outbox WHERE client_message_id = ?",
        vec![Value::from(client_message_id.to_string())],
    ))
    .await
    .map_err(|e| format!("删除 v2_outbox 失败: {e}"))?;
    Ok(())
}

pub async fn list_outbox_items_db(
    db: &DatabaseConnection,
    room_id: Option<&str>,
) -> Result<Vec<V2OutboxRecord>, String> {
    let stmt = match room_id {
        Some(rid) if !rid.trim().is_empty() => Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT client_message_id, room_id, member_epoch, kind, body_json,
                    mentions_json, in_reply_to, status, error_code, created_at
             FROM v2_outbox WHERE room_id = ? ORDER BY created_at ASC",
            vec![Value::from(rid.to_string())],
        ),
        _ => Statement::from_string(
            DbBackend::Sqlite,
            "SELECT client_message_id, room_id, member_epoch, kind, body_json,
                    mentions_json, in_reply_to, status, error_code, created_at
             FROM v2_outbox ORDER BY created_at ASC"
                .to_string(),
        ),
    };
    let rows = db
        .query_all(stmt)
        .await
        .map_err(|e| format!("查询 v2_outbox 失败: {e}"))?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(V2OutboxRecord {
            client_message_id: row
                .try_get("", "client_message_id")
                .map_err(|e| e.to_string())?,
            room_id: row.try_get("", "room_id").map_err(|e| e.to_string())?,
            member_epoch: row.try_get("", "member_epoch").map_err(|e| e.to_string())?,
            kind: row.try_get("", "kind").map_err(|e| e.to_string())?,
            body_json: row.try_get("", "body_json").map_err(|e| e.to_string())?,
            mentions_json: row
                .try_get("", "mentions_json")
                .map_err(|e| e.to_string())?,
            in_reply_to: row.try_get("", "in_reply_to").map_err(|e| e.to_string())?,
            status: row.try_get("", "status").map_err(|e| e.to_string())?,
            error_code: row.try_get("", "error_code").map_err(|e| e.to_string())?,
            created_at: row.try_get("", "created_at").map_err(|e| e.to_string())?,
        });
    }
    Ok(out)
}

pub async fn upsert_contacts_db(
    db: &DatabaseConnection,
    contacts: &[V2ContactRecord],
) -> Result<(), String> {
    if contacts.is_empty() {
        return Ok(());
    }
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    for c in contacts {
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO v2_contacts (
                user_id, username, display_name, avatar_url, account_type, remark, blocked, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
                username = excluded.username,
                display_name = excluded.display_name,
                avatar_url = excluded.avatar_url,
                account_type = excluded.account_type,
                remark = excluded.remark,
                blocked = excluded.blocked,
                updated_at = excluded.updated_at",
            vec![
                Value::from(c.user_id.clone()),
                Value::from(c.username.clone()),
                Value::from(c.display_name.clone()),
                Value::from(c.avatar_url.clone()),
                Value::from(c.account_type.clone()),
                Value::from(c.remark.clone()),
                Value::from(if c.blocked { 1_i32 } else { 0_i32 }),
                Value::from(c.updated_at),
            ],
        ))
        .await
        .map_err(|e| format!("upsert v2_contacts 失败: {e}"))?;
    }
    tx.commit().await.map_err(|e| format!("提交事务失败: {e}"))
}

pub async fn list_contacts_db(db: &DatabaseConnection) -> Result<Vec<V2ContactRecord>, String> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT user_id, username, display_name, avatar_url, account_type, remark, blocked, updated_at
             FROM v2_contacts ORDER BY username ASC"
                .to_string(),
        ))
        .await
        .map_err(|e| format!("查询 v2_contacts 失败: {e}"))?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let blocked: i32 = row.try_get("", "blocked").unwrap_or(0);
        out.push(V2ContactRecord {
            user_id: row.try_get("", "user_id").map_err(|e| e.to_string())?,
            username: row.try_get("", "username").map_err(|e| e.to_string())?,
            display_name: row.try_get("", "display_name").map_err(|e| e.to_string())?,
            avatar_url: row.try_get("", "avatar_url").map_err(|e| e.to_string())?,
            account_type: row.try_get("", "account_type").map_err(|e| e.to_string())?,
            remark: row.try_get("", "remark").map_err(|e| e.to_string())?,
            blocked: blocked != 0,
            updated_at: row.try_get("", "updated_at").map_err(|e| e.to_string())?,
        });
    }
    Ok(out)
}

pub async fn delete_contact_db(db: &DatabaseConnection, user_id: &str) -> Result<(), String> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM v2_contacts WHERE user_id = ?",
        vec![Value::from(user_id.to_string())],
    ))
    .await
    .map_err(|e| format!("删除 v2_contacts 失败: {e}"))?;
    Ok(())
}

pub async fn replace_contacts_db(
    db: &DatabaseConnection,
    contacts: &[V2ContactRecord],
) -> Result<(), String> {
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    tx.execute(Statement::from_string(
        DbBackend::Sqlite,
        "DELETE FROM v2_contacts".to_string(),
    ))
    .await
    .map_err(|e| format!("清空 v2_contacts 失败: {e}"))?;
    for c in contacts {
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO v2_contacts (
                user_id, username, display_name, avatar_url, account_type, remark, blocked, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
                username = excluded.username,
                display_name = excluded.display_name,
                avatar_url = excluded.avatar_url,
                account_type = excluded.account_type,
                remark = excluded.remark,
                blocked = excluded.blocked,
                updated_at = excluded.updated_at",
            vec![
                Value::from(c.user_id.clone()),
                Value::from(c.username.clone()),
                Value::from(c.display_name.clone()),
                Value::from(c.avatar_url.clone()),
                Value::from(c.account_type.clone()),
                Value::from(c.remark.clone()),
                Value::from(if c.blocked { 1_i32 } else { 0_i32 }),
                Value::from(c.updated_at),
            ],
        ))
        .await
        .map_err(|e| format!("replace v2_contacts 失败: {e}"))?;
    }
    tx.commit().await.map_err(|e| format!("提交事务失败: {e}"))
}

pub async fn upsert_read_position_db(
    db: &DatabaseConnection,
    room_id: &str,
    read_seq: &str,
    member_epoch: &str,
) -> Result<(), String> {
    let next_read = parse_unsigned_seq(read_seq)?;
    let next_epoch = parse_unsigned_seq(member_epoch)?;
    let next_read_str = next_read.to_string();
    let next_epoch_str = next_epoch.to_string();
    let read_seq_num = next_read.min(i64::MAX as u128) as i64;
    let now_ms = chrono::Utc::now().timestamp_millis();

    // 事务内以无符号整数语义严格比较 (member_epoch, read_seq)：
    // - 禁止任何字典序字符串比较（如 "9" vs "10"）
    // - 忽略过期的更小 member_epoch
    // - 同 member_epoch 仅在 read_seq 严格增大时推进；更大 member_epoch 允许重置
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    let existing = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT read_seq, member_epoch FROM v2_read_positions WHERE room_id = ?",
            vec![Value::from(room_id.to_string())],
        ))
        .await
        .map_err(|e| format!("查询 v2_read_positions 失败: {e}"))?;

    if let Some(row) = existing {
        let existing_read_str: String = row.try_get("", "read_seq").map_err(|e| e.to_string())?;
        let existing_epoch_str: String =
            row.try_get("", "member_epoch").map_err(|e| e.to_string())?;
        let existing_read = parse_unsigned_seq(&existing_read_str)?;
        let existing_epoch = parse_unsigned_seq(&existing_epoch_str)?;

        if next_epoch < existing_epoch
            || (next_epoch == existing_epoch && next_read <= existing_read)
        {
            tx.commit()
                .await
                .map_err(|e| format!("提交事务失败: {e}"))?;
            return Ok(());
        }
    }

    tx.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO v2_read_positions (room_id, read_seq, read_seq_num, member_epoch, synced_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(room_id) DO UPDATE SET
            read_seq = excluded.read_seq,
            read_seq_num = excluded.read_seq_num,
            member_epoch = excluded.member_epoch,
            synced_at = excluded.synced_at",
        vec![
            Value::from(room_id.to_string()),
            Value::from(next_read_str),
            Value::from(read_seq_num),
            Value::from(next_epoch_str),
            Value::from(now_ms),
        ],
    ))
    .await
    .map_err(|e| format!("更新 v2_read_positions 失败: {e}"))?;
    tx.commit().await.map_err(|e| format!("提交事务失败: {e}"))
}

pub async fn get_read_position_db(
    db: &DatabaseConnection,
    room_id: &str,
) -> Result<Option<V2ReadPositionRecord>, String> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT room_id, read_seq, member_epoch FROM v2_read_positions WHERE room_id = ?",
            vec![Value::from(room_id.to_string())],
        ))
        .await
        .map_err(|e| format!("读取 v2_read_positions 失败: {e}"))?;
    match row {
        Some(r) => Ok(Some(V2ReadPositionRecord {
            room_id: r.try_get("", "room_id").map_err(|e| e.to_string())?,
            read_seq: r.try_get("", "read_seq").map_err(|e| e.to_string())?,
            member_epoch: r.try_get("", "member_epoch").map_err(|e| e.to_string())?,
        })),
        None => Ok(None),
    }
}

pub async fn list_read_positions_db(
    db: &DatabaseConnection,
) -> Result<Vec<V2ReadPositionRecord>, String> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT room_id, read_seq, member_epoch FROM v2_read_positions".to_string(),
        ))
        .await
        .map_err(|e| format!("批量读取 v2_read_positions 失败: {e}"))?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(V2ReadPositionRecord {
            room_id: r.try_get("", "room_id").map_err(|e| e.to_string())?,
            read_seq: r.try_get("", "read_seq").map_err(|e| e.to_string())?,
            member_epoch: r.try_get("", "member_epoch").map_err(|e| e.to_string())?,
        });
    }
    Ok(out)
}

pub async fn upsert_attachment_meta_db(
    db: &DatabaseConnection,
    meta: &V2AttachmentRecord,
) -> Result<(), String> {
    let rel_path = meta.local_path_or_key.clone().unwrap_or_default();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO v2_attachments_local (
            attachment_id, room_id, file_name, content_type, byte_size,
            sha256, local_rel_path, expires_at, downloaded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(attachment_id) DO UPDATE SET
            room_id = excluded.room_id,
            file_name = excluded.file_name,
            content_type = excluded.content_type,
            byte_size = excluded.byte_size,
            sha256 = excluded.sha256,
            local_rel_path = excluded.local_rel_path,
            expires_at = excluded.expires_at,
            downloaded_at = excluded.downloaded_at",
        vec![
            Value::from(meta.attachment_id.clone()),
            Value::from(meta.room_id.clone()),
            Value::from(meta.file_name.clone()),
            Value::from(meta.content_type.clone()),
            Value::from(meta.byte_size),
            Value::from(meta.sha256.clone()),
            Value::from(rel_path),
            Value::from(meta.expires_at.clone()),
            Value::from(meta.downloaded_at),
        ],
    ))
    .await
    .map_err(|e| format!("写入 v2_attachments_local 失败: {e}"))?;
    Ok(())
}

pub async fn get_attachment_meta_db(
    db: &DatabaseConnection,
    attachment_id: &str,
) -> Result<Option<V2AttachmentRecord>, String> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT attachment_id, room_id, file_name, content_type, byte_size,
                    sha256, local_rel_path, expires_at, downloaded_at
             FROM v2_attachments_local WHERE attachment_id = ?",
            vec![Value::from(attachment_id.to_string())],
        ))
        .await
        .map_err(|e| format!("查询 v2_attachments_local 失败: {e}"))?;

    match row {
        Some(r) => {
            let rel: String = r.try_get("", "local_rel_path").unwrap_or_default();
            let cached = !rel.is_empty();
            Ok(Some(V2AttachmentRecord {
                attachment_id: r.try_get("", "attachment_id").map_err(|e| e.to_string())?,
                room_id: r.try_get("", "room_id").map_err(|e| e.to_string())?,
                file_name: r.try_get("", "file_name").map_err(|e| e.to_string())?,
                content_type: r.try_get("", "content_type").map_err(|e| e.to_string())?,
                byte_size: r.try_get("", "byte_size").map_err(|e| e.to_string())?,
                sha256: r.try_get("", "sha256").map_err(|e| e.to_string())?,
                local_path_or_key: if cached { Some(rel) } else { None },
                cached_locally: cached,
                expires_at: r.try_get("", "expires_at").map_err(|e| e.to_string())?,
                downloaded_at: r.try_get("", "downloaded_at").map_err(|e| e.to_string())?,
            }))
        }
        None => Ok(None),
    }
}

pub async fn get_meta_db(db: &DatabaseConnection, key: &str) -> Result<Option<String>, String> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM v2_kv_meta WHERE key = ?",
            vec![Value::from(key.to_string())],
        ))
        .await
        .map_err(|e| format!("查询 v2_kv_meta 失败: {e}"))?;
    match row {
        Some(r) => Ok(Some(r.try_get("", "value").map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

pub async fn set_meta_db(db: &DatabaseConnection, key: &str, value: &str) -> Result<(), String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO v2_kv_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        vec![
            Value::from(key.to_string()),
            Value::from(value.to_string()),
            Value::from(now_ms),
        ],
    ))
    .await
    .map_err(|e| format!("写入 v2_kv_meta 失败: {e}"))?;
    Ok(())
}

pub async fn delete_meta_db(db: &DatabaseConnection, key: &str) -> Result<(), String> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM v2_kv_meta WHERE key = ?",
        vec![Value::from(key.to_string())],
    ))
    .await
    .map_err(|e| format!("删除 v2_kv_meta 失败: {e}"))?;
    Ok(())
}

// ---------- Tauri Commands (每条命令强制校验 sessionEpoch) ----------

#[tauri::command]
pub async fn v2_storage_upsert_rooms(
    state: State<'_, crate::AppData>,
    rooms: Vec<V2RoomRecord>,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    upsert_rooms_db(&binding.db, &rooms).await
}

#[tauri::command]
pub async fn v2_storage_list_rooms(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<Vec<V2RoomRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    list_rooms_db(&binding.db).await
}

#[tauri::command]
pub async fn v2_storage_delete_room(
    state: State<'_, crate::AppData>,
    room_id: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    delete_room_db_with_paths(&binding.db, &room_id, Some(&binding.paths)).await
}

#[tauri::command]
pub async fn v2_storage_upsert_messages(
    state: State<'_, crate::AppData>,
    messages: Vec<V2MessageRecord>,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    upsert_messages_db(&binding.db, &messages).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListRoomMessagesInput {
    pub room_id: String,
    pub before_seq: Option<String>,
    pub limit: i64,
}

#[tauri::command]
pub async fn v2_storage_list_room_messages(
    state: State<'_, crate::AppData>,
    params: ListRoomMessagesInput,
    session_epoch: u64,
) -> Result<Vec<V2MessageRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    list_room_messages_db(
        &binding.db,
        &params.room_id,
        params.before_seq.as_deref(),
        params.limit,
    )
    .await
}

#[tauri::command]
pub async fn v2_storage_delete_room_messages_up_to_seq(
    state: State<'_, crate::AppData>,
    room_id: String,
    max_seq_inclusive: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    delete_room_messages_up_to_seq_db(&binding.db, &room_id, &max_seq_inclusive).await
}

#[tauri::command]
pub async fn v2_storage_put_outbox_item(
    state: State<'_, crate::AppData>,
    item: V2OutboxRecord,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    put_outbox_item_db(&binding.db, &item).await
}

#[tauri::command]
pub async fn v2_storage_remove_outbox_item(
    state: State<'_, crate::AppData>,
    client_message_id: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    remove_outbox_item_db(&binding.db, &client_message_id).await
}

#[tauri::command]
pub async fn v2_storage_list_outbox_items(
    state: State<'_, crate::AppData>,
    room_id: Option<String>,
    session_epoch: u64,
) -> Result<Vec<V2OutboxRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    list_outbox_items_db(&binding.db, room_id.as_deref()).await
}

#[tauri::command]
pub async fn v2_storage_upsert_contacts(
    state: State<'_, crate::AppData>,
    contacts: Vec<V2ContactRecord>,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    upsert_contacts_db(&binding.db, &contacts).await
}

#[tauri::command]
pub async fn v2_storage_list_contacts(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<Vec<V2ContactRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    list_contacts_db(&binding.db).await
}

#[tauri::command]
pub async fn v2_storage_delete_contact(
    state: State<'_, crate::AppData>,
    user_id: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    delete_contact_db(&binding.db, &user_id).await
}

#[tauri::command]
pub async fn v2_storage_replace_contacts(
    state: State<'_, crate::AppData>,
    contacts: Vec<V2ContactRecord>,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    replace_contacts_db(&binding.db, &contacts).await
}

#[tauri::command]
pub async fn v2_storage_upsert_read_position(
    state: State<'_, crate::AppData>,
    room_id: String,
    read_seq: String,
    member_epoch: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    upsert_read_position_db(&binding.db, &room_id, &read_seq, &member_epoch).await
}

#[tauri::command]
pub async fn v2_storage_get_read_position(
    state: State<'_, crate::AppData>,
    room_id: String,
    session_epoch: u64,
) -> Result<Option<V2ReadPositionRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    get_read_position_db(&binding.db, &room_id).await
}

#[tauri::command]
pub async fn v2_storage_list_read_positions(
    state: State<'_, crate::AppData>,
    session_epoch: u64,
) -> Result<Vec<V2ReadPositionRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    list_read_positions_db(&binding.db).await
}

#[tauri::command]
pub async fn v2_storage_upsert_attachment_meta(
    state: State<'_, crate::AppData>,
    meta: V2AttachmentRecord,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    upsert_attachment_meta_db(&binding.db, &meta).await
}

#[tauri::command]
pub async fn v2_storage_get_attachment_meta(
    state: State<'_, crate::AppData>,
    attachment_id: String,
    session_epoch: u64,
) -> Result<Option<V2AttachmentRecord>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    get_attachment_meta_db(&binding.db, &attachment_id).await
}

#[tauri::command]
pub async fn v2_storage_get_meta(
    state: State<'_, crate::AppData>,
    key: String,
    session_epoch: u64,
) -> Result<Option<String>, String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    get_meta_db(&binding.db, &key).await
}

#[tauri::command]
pub async fn v2_storage_set_meta(
    state: State<'_, crate::AppData>,
    key: String,
    value: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    set_meta_db(&binding.db, &key, &value).await
}

#[tauri::command]
pub async fn v2_storage_delete_meta(
    state: State<'_, crate::AppData>,
    key: String,
    session_epoch: u64,
) -> Result<(), String> {
    let binding = state
        .v2_session
        .get_binding_for_epoch(session_epoch)
        .await?;
    delete_meta_db(&binding.db, &key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope::AccountPaths;
    use crate::session::open_and_verify_v2_db;

    #[tokio::test]
    async fn messages_paginate_numerically_and_read_position_is_monotonic() {
        let root = std::env::temp_dir().join(format!("hula_v2_store_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_test_1").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_test_1")
            .await
            .unwrap();

        let mk = |id: &str, seq: &str| V2MessageRecord {
            room_id: "r1".into(),
            message_id: id.into(),
            seq: seq.into(),
            sender_id: "u1".into(),
            sender_type: "HUMAN".into(),
            kind: "TEXT".into(),
            body_json: "{}".into(),
            mentions_json: None,
            in_reply_to: None,
            client_message_id: None,
            committed_at: "2026-12-10T01:00:00.000Z".into(),
        };
        upsert_messages_db(&db, &[mk("m2", "2"), mk("m10", "10"), mk("m9", "9")])
            .await
            .unwrap();

        let page1 = list_room_messages_db(&db, "r1", None, 2).await.unwrap();
        let seqs1: Vec<&str> = page1.iter().map(|m| m.seq.as_str()).collect();
        assert_eq!(seqs1, vec!["9", "10"]);

        let page2 = list_room_messages_db(&db, "r1", Some("9"), 5)
            .await
            .unwrap();
        let seqs2: Vec<&str> = page2.iter().map(|m| m.seq.as_str()).collect();
        assert_eq!(seqs2, vec!["2"]);

        // 已读游标同 member_epoch 单调取大；更大 member_epoch 允许重置；过期的更小 member_epoch 忽略；严格数值比较 "9" < "10"
        upsert_read_position_db(&db, "r1", "9", "1").await.unwrap();
        upsert_read_position_db(&db, "r1", "10", "1").await.unwrap();
        upsert_read_position_db(&db, "r1", "9", "1").await.unwrap();
        assert_eq!(
            get_read_position_db(&db, "r1")
                .await
                .unwrap()
                .unwrap()
                .read_seq,
            "10"
        );
        upsert_read_position_db(&db, "r1", "2", "2").await.unwrap();
        // 过期更小 member_epoch="1" 不得覆盖已升级的 member_epoch="2"
        upsert_read_position_db(&db, "r1", "99", "1").await.unwrap();
        let updated = get_read_position_db(&db, "r1").await.unwrap().unwrap();
        assert_eq!(updated.read_seq, "2");
        assert_eq!(updated.member_epoch, "2");
        // 大整数 64-bit seq 精确数值比较（非字典序）
        upsert_read_position_db(&db, "r1", "9007199254740993", "2")
            .await
            .unwrap();
        upsert_read_position_db(&db, "r1", "9007199254740992", "2")
            .await
            .unwrap();
        assert_eq!(
            get_read_position_db(&db, "r1")
                .await
                .unwrap()
                .unwrap()
                .read_seq,
            "9007199254740993"
        );

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn contacts_delete_and_transactional_replace_including_empty() {
        let root = std::env::temp_dir().join(format!("hula_v2_contacts_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_contacts_1").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_contacts_1")
            .await
            .unwrap();

        let mk_contact = |id: &str, uname: &str, blocked: bool| V2ContactRecord {
            user_id: id.into(),
            username: uname.into(),
            display_name: uname.to_uppercase(),
            avatar_url: None,
            account_type: "HUMAN".into(),
            remark: None,
            blocked,
            updated_at: 1_700_000_000_000,
        };

        upsert_contacts_db(
            &db,
            &[
                mk_contact("u_a", "alice", false),
                mk_contact("u_b", "bob", true),
            ],
        )
        .await
        .unwrap();
        assert_eq!(list_contacts_db(&db).await.unwrap().len(), 2);

        delete_contact_db(&db, "u_a").await.unwrap();
        let after_del = list_contacts_db(&db).await.unwrap();
        assert_eq!(after_del.len(), 1);
        assert_eq!(after_del[0].user_id, "u_b");

        replace_contacts_db(&db, &[mk_contact("u_c", "carol", false)])
            .await
            .unwrap();
        let after_replace = list_contacts_db(&db).await.unwrap();
        assert_eq!(after_replace.len(), 1);
        assert_eq!(after_replace[0].user_id, "u_c");

        // 空列表必须执行 DELETE FROM v2_contacts，绝不早退
        replace_contacts_db(&db, &[]).await.unwrap();
        assert!(list_contacts_db(&db).await.unwrap().is_empty());

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn room_atomic_delete_purges_all_room_tables_and_unreferenced_attachment_files() {
        let root = std::env::temp_dir().join(format!("hula_v2_room_del_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_room_del").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_room_del")
            .await
            .unwrap();

        let mk_room = |id: &str, epoch: &str, join_after: Option<&str>| V2RoomRecord {
            room_id: id.into(),
            room_type: "GROUP".into(),
            parent_room_id: None,
            parent_room_type: None,
            creator_id: None,
            last_mention_seq: None,
            name: id.into(),
            avatar_url: None,
            peer_user_id: None,
            owner_id: Some("u_owner".into()),
            member_epoch: epoch.into(),
            membership_version: "1".into(),
            join_after_seq: join_after.map(|s| s.to_string()),
            pinned: false,
            muted: false,
            room_last_seq: "10".into(),
            server_unread_count: 1,
            preview_json: None,
            updated_at: "2026-12-12T00:00:00.000Z".into(),
        };
        upsert_rooms_db(
            &db,
            &[mk_room("r1", "3", Some("0")), mk_room("r2", "1", None)],
        )
        .await
        .unwrap();

        let mk_msg = |room: &str, id: &str, seq: &str| V2MessageRecord {
            room_id: room.into(),
            message_id: id.into(),
            seq: seq.into(),
            sender_id: "u1".into(),
            sender_type: "HUMAN".into(),
            kind: "TEXT".into(),
            body_json: r#"{"text":"secret"}"#.into(),
            mentions_json: None,
            in_reply_to: None,
            client_message_id: None,
            committed_at: "2026-12-12T00:00:01.000Z".into(),
        };
        upsert_messages_db(
            &db,
            &[
                mk_msg("r1", "m1", "1"),
                mk_msg("r1", "m2", "2"),
                mk_msg("r2", "m_r2", "1"),
            ],
        )
        .await
        .unwrap();

        upsert_read_position_db(&db, "r1", "2", "3").await.unwrap();
        upsert_read_position_db(&db, "r2", "1", "1").await.unwrap();

        let mk_outbox = |cid: &str, room: &str, epoch: &str| V2OutboxRecord {
            client_message_id: cid.into(),
            room_id: room.into(),
            member_epoch: epoch.into(),
            kind: "TEXT".into(),
            body_json: r#"{"text":"pending"}"#.into(),
            mentions_json: None,
            in_reply_to: None,
            status: "FAILED".into(),
            error_code: Some("NETWORK_ERROR".into()),
            created_at: 100,
        };
        put_outbox_item_db(&db, &mk_outbox("cid_r1", "r1", "3"))
            .await
            .unwrap();
        put_outbox_item_db(&db, &mk_outbox("cid_r2", "r2", "1"))
            .await
            .unwrap();

        // 创建真实附件文件：r1 独占文件应被删除；r1/r2 共享路径文件必须保留；缺失文件不得令事务失败
        let r1_only_file = paths.attachments_dir.join("r1_only.bin");
        let shared_file = paths.attachments_dir.join("shared.bin");
        let r2_only_file = paths.attachments_dir.join("r2_only.bin");
        std::fs::write(&r1_only_file, b"r1-bytes").unwrap();
        std::fs::write(&shared_file, b"shared-bytes").unwrap();
        std::fs::write(&r2_only_file, b"r2-bytes").unwrap();

        let mk_att = |aid: &str, room: &str, rel: &str| V2AttachmentRecord {
            attachment_id: aid.into(),
            room_id: room.into(),
            file_name: "f.bin".into(),
            content_type: "application/octet-stream".into(),
            byte_size: 8,
            sha256: None,
            local_path_or_key: Some(rel.into()),
            cached_locally: true,
            expires_at: None,
            downloaded_at: 100,
        };
        upsert_attachment_meta_db(&db, &mk_att("att_r1_only", "r1", "attachments/r1_only.bin"))
            .await
            .unwrap();
        upsert_attachment_meta_db(
            &db,
            &mk_att("att_r1_shared", "r1", "attachments/shared.bin"),
        )
        .await
        .unwrap();
        upsert_attachment_meta_db(
            &db,
            &mk_att("att_r1_missing", "r1", "attachments/missing.bin"),
        )
        .await
        .unwrap();
        upsert_attachment_meta_db(
            &db,
            &mk_att("att_r2_shared", "r2", "attachments/shared.bin"),
        )
        .await
        .unwrap();
        upsert_attachment_meta_db(&db, &mk_att("att_r2_only", "r2", "attachments/r2_only.bin"))
            .await
            .unwrap();

        delete_room_db_with_paths(&db, "r1", Some(&paths))
            .await
            .unwrap();

        // r1 全量表与独占文件清空
        let rooms = list_rooms_db(&db).await.unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].room_id, "r2");
        assert!(
            list_room_messages_db(&db, "r1", None, 50)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(get_read_position_db(&db, "r1").await.unwrap().is_none());
        assert!(
            list_outbox_items_db(&db, Some("r1"))
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            get_attachment_meta_db(&db, "att_r1_only")
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            get_attachment_meta_db(&db, "att_r1_shared")
                .await
                .unwrap()
                .is_none()
        );
        assert!(!r1_only_file.exists());

        // r2 与共享文件完好无损
        assert_eq!(
            list_room_messages_db(&db, "r2", None, 50)
                .await
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            get_read_position_db(&db, "r2")
                .await
                .unwrap()
                .unwrap()
                .read_seq,
            "1"
        );
        assert_eq!(
            list_outbox_items_db(&db, Some("r2")).await.unwrap().len(),
            1
        );
        assert!(
            get_attachment_meta_db(&db, "att_r2_shared")
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            get_attachment_meta_db(&db, "att_r2_only")
                .await
                .unwrap()
                .is_some()
        );
        assert!(shared_file.exists());
        assert!(r2_only_file.exists());

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn join_after_seq_persists_and_purges_pre_boundary_messages_preserving_same_epoch_history()
     {
        let root = std::env::temp_dir().join(format!("hula_v2_join_seq_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_join_seq").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_join_seq")
            .await
            .unwrap();

        upsert_rooms_db(
            &db,
            &[V2RoomRecord {
                room_id: "r_rejoin".into(),
                room_type: "GROUP".into(),
                parent_room_id: None,
                parent_room_type: None,
                creator_id: None,
                last_mention_seq: None,
                name: "Rejoin Room".into(),
                avatar_url: None,
                peer_user_id: None,
                owner_id: Some("u_owner".into()),
                member_epoch: "4".into(),
                membership_version: "5".into(),
                join_after_seq: Some("3".into()),
                pinned: false,
                muted: false,
                room_last_seq: "10".into(),
                server_unread_count: 0,
                preview_json: None,
                updated_at: "2026-12-12T00:00:00.000Z".into(),
            }],
        )
        .await
        .unwrap();

        let rooms = list_rooms_db(&db).await.unwrap();
        assert_eq!(rooms.len(), 1);
        assert_eq!(rooms[0].join_after_seq.as_deref(), Some("3"));

        let mk_msg = |room: &str, id: &str, seq: &str| V2MessageRecord {
            room_id: room.into(),
            message_id: id.into(),
            seq: seq.into(),
            sender_id: "u_other".into(),
            sender_type: "HUMAN".into(),
            kind: "TEXT".into(),
            body_json: format!(r#"{{"text":"msg-{seq}"}}"#),
            mentions_json: None,
            in_reply_to: None,
            client_message_id: None,
            committed_at: "2026-12-12T00:00:01.000Z".into(),
        };

        upsert_messages_db(
            &db,
            &[
                mk_msg("r_rejoin", "m1", "1"),
                mk_msg("r_rejoin", "m2", "2"),
                mk_msg("r_rejoin", "m3", "3"),
                mk_msg("r_rejoin", "m4", "4"),
                mk_msg("r_rejoin", "m5", "5"),
                mk_msg("r_rejoin", "m10", "10"),
                mk_msg("r_other", "o1", "1"),
                mk_msg("r_other", "o2", "2"),
            ],
        )
        .await
        .unwrap();

        delete_room_messages_up_to_seq_db(&db, "r_rejoin", "3")
            .await
            .unwrap();

        let remaining = list_room_messages_db(&db, "r_rejoin", None, 50)
            .await
            .unwrap();
        let remaining_seqs: Vec<&str> = remaining.iter().map(|m| m.seq.as_str()).collect();
        assert_eq!(remaining_seqs, vec!["4", "5", "10"]);

        // 另一房间与同代次 seq > join_after_seq 历史完整保留
        let other_msgs = list_room_messages_db(&db, "r_other", None, 50)
            .await
            .unwrap();
        assert_eq!(other_msgs.len(), 2);

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn list_read_positions_returns_all_persisted_rooms() {
        let root = std::env::temp_dir().join(format!("hula_v2_read_pos_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_read_pos").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_read_pos")
            .await
            .unwrap();

        assert!(list_read_positions_db(&db).await.unwrap().is_empty());

        upsert_read_position_db(&db, "r_alpha", "42", "1")
            .await
            .unwrap();
        upsert_read_position_db(&db, "r_beta", "9007199254740993", "3")
            .await
            .unwrap();
        upsert_read_position_db(&db, "r_gamma", "7", "2")
            .await
            .unwrap();

        let mut positions = list_read_positions_db(&db).await.unwrap();
        positions.sort_by(|a, b| a.room_id.cmp(&b.room_id));
        assert_eq!(positions.len(), 3);
        assert_eq!(positions[0].room_id, "r_alpha");
        assert_eq!(positions[0].read_seq, "42");
        assert_eq!(positions[0].member_epoch, "1");
        assert_eq!(positions[1].room_id, "r_beta");
        assert_eq!(positions[1].read_seq, "9007199254740993");
        assert_eq!(positions[1].member_epoch, "3");
        assert_eq!(positions[2].room_id, "r_gamma");
        assert_eq!(positions[2].read_seq, "7");
        assert_eq!(positions[2].member_epoch, "2");

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn topic_room_fields_persist_and_roundtrip_via_v2_rooms_migration() {
        let root =
            std::env::temp_dir().join(format!("hula_v2_topic_room_{}", uuid::Uuid::new_v4()));
        let dep = "http://localhost:8088/api/v2";
        let paths = AccountPaths::from_data_root(&root, dep, "usr_topic").unwrap();
        let db = open_and_verify_v2_db(&paths, dep, "usr_topic")
            .await
            .unwrap();

        upsert_rooms_db(
            &db,
            &[
                V2RoomRecord {
                    room_id: "grp_parent_1".into(),
                    room_type: "GROUP".into(),
                    parent_room_id: None,
                    parent_room_type: None,
                    creator_id: None,
                    last_mention_seq: None,
                    name: "研发协作群".into(),
                    avatar_url: None,
                    peer_user_id: None,
                    owner_id: Some("usr_owner".into()),
                    member_epoch: "1".into(),
                    membership_version: "1".into(),
                    join_after_seq: Some("0".into()),
                    pinned: false,
                    muted: false,
                    room_last_seq: "10".into(),
                    server_unread_count: 0,
                    preview_json: None,
                    updated_at: "2026-12-30T10:00:00.000Z".into(),
                },
                V2RoomRecord {
                    room_id: "top_child_1".into(),
                    room_type: "TOPIC".into(),
                    parent_room_id: Some("grp_parent_1".into()),
                    parent_room_type: Some("GROUP".into()),
                    creator_id: Some("usr_owner".into()),
                    last_mention_seq: Some("42".into()),
                    name: "架构联调·接口方案".into(),
                    avatar_url: None,
                    peer_user_id: None,
                    owner_id: None,
                    member_epoch: "1".into(),
                    membership_version: "2".into(),
                    join_after_seq: Some("0".into()),
                    pinned: false,
                    muted: false,
                    room_last_seq: "42".into(),
                    server_unread_count: 0,
                    preview_json: None,
                    updated_at: "2026-12-30T10:05:00.000Z".into(),
                },
            ],
        )
        .await
        .unwrap();

        let rooms = list_rooms_db(&db).await.unwrap();
        assert_eq!(rooms.len(), 2);
        let topic = rooms.iter().find(|r| r.room_id == "top_child_1").unwrap();
        assert_eq!(topic.room_type, "TOPIC");
        assert_eq!(topic.parent_room_id.as_deref(), Some("grp_parent_1"));
        assert_eq!(topic.parent_room_type.as_deref(), Some("GROUP"));
        assert_eq!(topic.creator_id.as_deref(), Some("usr_owner"));
        assert_eq!(topic.last_mention_seq.as_deref(), Some("42"));

        // 更新 last_mention_seq 与名称后再次读取验证 ON CONFLICT DO UPDATE
        let mut updated_topic = topic.clone();
        updated_topic.name = "接口方案终版".into();
        updated_topic.last_mention_seq = Some("45".into());
        upsert_rooms_db(&db, &[updated_topic]).await.unwrap();

        let rooms_after = list_rooms_db(&db).await.unwrap();
        let topic_after = rooms_after
            .iter()
            .find(|r| r.room_id == "top_child_1")
            .unwrap();
        assert_eq!(topic_after.name, "接口方案终版");
        assert_eq!(topic_after.last_mention_seq.as_deref(), Some("45"));

        db.close().await.unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }
}
