use sea_orm_migration::prelude::*;

mod m20261210_000001_v2_init;
mod m20261212_000002_v2_room_join_after_seq;

/// 独立于 v1 `Migrator` 的 V2 SQLite 迁移器，管理 8 张 v2 核心表。
pub struct V2Migrator;

#[async_trait::async_trait]
impl MigratorTrait for V2Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20261210_000001_v2_init::Migration),
            Box::new(m20261212_000002_v2_room_join_after_seq::Migration),
        ]
    }
}
