pub use sea_orm_migration::prelude::*;

mod m20261210_000001_v2_init;
mod m20261212_000002_v2_room_join_after_seq;
mod m20261231_000003_v2_room_topic_fields;

/// V2 SQLite 迁移器，管理 8 张 v2 核心表。
pub struct V2Migrator;

#[async_trait::async_trait]
impl MigratorTrait for V2Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20261210_000001_v2_init::Migration),
            Box::new(m20261212_000002_v2_room_join_after_seq::Migration),
            Box::new(m20261231_000003_v2_room_topic_fields::Migration),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_migrator_names_remain_identical_after_relocation() {
        let names: Vec<String> = V2Migrator::migrations()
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
}
