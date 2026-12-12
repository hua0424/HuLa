use entity::v2::{
    V2AttachmentRecord, V2ContactRecord, V2MessageRecord, V2OutboxRecord, V2ReadPositionRecord,
    V2RoomRecord,
};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait, Value};
use serde::Deserialize;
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

pub async fn upsert_rooms_db(
    db: &DatabaseConnection,
    rooms: &[V2RoomRecord],
) -> Result<(), String> {
    if rooms.is_empty() {
        return Ok(());
    }
    let tx = db.begin().await.map_err(|e| format!("开启事务失败: {e}"))?;
    for room in rooms {
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO v2_rooms (
                room_id, room_type, name, avatar_url, peer_user_id, owner_id,
                member_epoch, membership_version, pinned, muted, room_last_seq,
                server_unread_count, preview_json, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(room_id) DO UPDATE SET
                room_type = excluded.room_type,
                name = excluded.name,
                avatar_url = excluded.avatar_url,
                peer_user_id = excluded.peer_user_id,
                owner_id = excluded.owner_id,
                member_epoch = excluded.member_epoch,
                membership_version = excluded.membership_version,
                pinned = excluded.pinned,
                muted = excluded.muted,
                room_last_seq = excluded.room_last_seq,
                server_unread_count = excluded.server_unread_count,
                preview_json = excluded.preview_json,
                updated_at = excluded.updated_at",
            vec![
                Value::from(room.room_id.clone()),
                Value::from(room.room_type.clone()),
                Value::from(room.name.clone()),
                Value::from(room.avatar_url.clone()),
                Value::from(room.peer_user_id.clone()),
                Value::from(room.owner_id.clone()),
                Value::from(room.member_epoch.clone()),
                Value::from(room.membership_version.clone()),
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
            "SELECT room_id, room_type, name, avatar_url, peer_user_id, owner_id,
                    member_epoch, membership_version, pinned, muted, room_last_seq,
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
        out.push(V2RoomRecord {
            room_id: row.try_get("", "room_id").map_err(|e| e.to_string())?,
            room_type: row.try_get("", "room_type").map_err(|e| e.to_string())?,
            name: row.try_get("", "name").map_err(|e| e.to_string())?,
            avatar_url: row.try_get("", "avatar_url").map_err(|e| e.to_string())?,
            peer_user_id: row.try_get("", "peer_user_id").map_err(|e| e.to_string())?,
            owner_id: row.try_get("", "owner_id").map_err(|e| e.to_string())?,
            member_epoch: row.try_get("", "member_epoch").map_err(|e| e.to_string())?,
            membership_version: row
                .try_get("", "membership_version")
                .map_err(|e| e.to_string())?,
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

pub async fn delete_room_db(db: &DatabaseConnection, room_id: &str) -> Result<(), String> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM v2_rooms WHERE room_id = ?",
        vec![Value::from(room_id.to_string())],
    ))
    .await
    .map_err(|e| format!("删除 v2_rooms 失败: {e}"))?;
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
    delete_room_db(&binding.db, &room_id).await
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
    use crate::v2::scope::AccountPaths;
    use crate::v2::session::open_and_verify_v2_db;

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
}
