use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{DbBackend, Statement};
use std::collections::HashSet;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let cols = db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "PRAGMA table_info(v2_rooms)".to_string(),
            ))
            .await?;
        let existing: HashSet<String> = cols
            .iter()
            .filter_map(|row| row.try_get::<String>("", "name").ok())
            .collect();

        for (col_name, ddl) in [
            (
                "parent_room_id",
                "ALTER TABLE v2_rooms ADD COLUMN parent_room_id TEXT NULL",
            ),
            (
                "parent_room_type",
                "ALTER TABLE v2_rooms ADD COLUMN parent_room_type TEXT NULL",
            ),
            (
                "creator_id",
                "ALTER TABLE v2_rooms ADD COLUMN creator_id TEXT NULL",
            ),
            (
                "last_mention_seq",
                "ALTER TABLE v2_rooms ADD COLUMN last_mention_seq TEXT NULL",
            ),
        ] {
            if !existing.contains(col_name) {
                db.execute_unprepared(ddl).await?;
            }
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
