use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{DbBackend, Statement};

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
        let has_join_after_seq = cols.iter().any(|row| {
            row.try_get::<String>("", "name")
                .map(|name| name == "join_after_seq")
                .unwrap_or(false)
        });
        if !has_join_after_seq {
            db.execute_unprepared(
                "ALTER TABLE v2_rooms ADD COLUMN join_after_seq TEXT NOT NULL DEFAULT '0'",
            )
            .await?;
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
