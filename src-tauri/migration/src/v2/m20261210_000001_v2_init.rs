use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::TransactionTrait;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection().begin().await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_scope_meta (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                deployment_key TEXT NOT NULL,
                account_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            )",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_kv_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_rooms (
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
                updated_at TEXT NOT NULL
            )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_v2_rooms_sort ON v2_rooms (pinned DESC, updated_at DESC, room_id ASC)",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_messages (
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
            )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_v2_msg_room_seq ON v2_messages (room_id, seq_num ASC)",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_v2_msg_client ON v2_messages (room_id, client_message_id)",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_outbox (
                client_message_id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL,
                member_epoch TEXT NOT NULL,
                kind TEXT NOT NULL,
                body_json TEXT NOT NULL,
                mentions_json TEXT,
                in_reply_to TEXT,
                status TEXT NOT NULL,
                error_code TEXT,
                created_at INTEGER NOT NULL
            )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_v2_outbox_room ON v2_outbox (room_id, created_at ASC)",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_contacts (
                user_id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                display_name TEXT NOT NULL,
                avatar_url TEXT,
                account_type TEXT NOT NULL,
                remark TEXT,
                blocked INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            )",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_read_positions (
                room_id TEXT PRIMARY KEY,
                read_seq TEXT NOT NULL,
                read_seq_num INTEGER NOT NULL,
                member_epoch TEXT NOT NULL,
                synced_at INTEGER NOT NULL
            )",
        )
        .await?;

        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS v2_attachments_local (
                attachment_id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL,
                file_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                byte_size INTEGER NOT NULL,
                sha256 TEXT,
                local_rel_path TEXT NOT NULL,
                expires_at TEXT,
                downloaded_at INTEGER NOT NULL
            )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_v2_attachments_room ON v2_attachments_local (room_id)",
        )
        .await?;

        db.commit().await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for table in [
            "v2_attachments_local",
            "v2_read_positions",
            "v2_contacts",
            "v2_outbox",
            "v2_messages",
            "v2_rooms",
            "v2_kv_meta",
            "v2_scope_meta",
        ] {
            db.execute_unprepared(&format!("DROP TABLE IF EXISTS {table}"))
                .await?;
        }
        Ok(())
    }
}
