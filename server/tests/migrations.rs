//! The migration runner (ADR 0009): versions come from the file names, each file runs whole, and
//! what was applied keeps a checksum.

mod common;

use common::*;
use lifelog_server::db::{Db, PG_MIGRATIONS, SQLITE_MIGRATIONS};
use sqlx::Row;

#[test]
fn both_dialects_list_the_same_numbered_files() {
    assert_eq!(PG_MIGRATIONS.len(), SQLITE_MIGRATIONS.len());
    for (i, (pg, lite)) in PG_MIGRATIONS.iter().zip(SQLITE_MIGRATIONS).enumerate() {
        assert_eq!((pg.version, lite.version), (i as i64 + 1, i as i64 + 1));
        assert_eq!(pg.name, lite.name);
        assert!(
            pg.name.starts_with(&format!("{:04}_", pg.version)),
            "{}",
            pg.name
        );
        assert_eq!(pg.checksum().len(), 64);
    }
}

async fn applied(db: &Db) -> Vec<(i64, Option<String>)> {
    sqlx::query("SELECT CAST(version AS BIGINT) AS v, checksum FROM lifelog_migrations ORDER BY v")
        .fetch_all(&db.pool)
        .await
        .unwrap()
        .iter()
        .map(|r| (r.get("v"), r.get("checksum")))
        .collect()
}

#[tokio::test]
async fn a_database_migrated_before_checksums_keeps_its_versions() {
    for (url, state) in backends().await {
        let db = &state.db;
        let all = applied(db).await;
        assert_eq!(all.len(), SQLITE_MIGRATIONS.len(), "{url}");
        assert!(all
            .iter()
            .all(|(_, c)| c.as_deref().is_some_and(|c| c.len() == 64)));
        // The table as the old runner made it: no checksum column.
        for q in [
            "CREATE TABLE old_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
            "INSERT INTO old_migrations SELECT version, applied_at FROM lifelog_migrations",
            "DROP TABLE lifelog_migrations",
            "ALTER TABLE old_migrations RENAME TO lifelog_migrations",
        ] {
            sqlx::query(q).execute(&db.pool).await.unwrap();
        }
        // An edited file is reported, not run again (the tables it makes exist already).
        let again = Db::connect(&url).await.unwrap();
        let all = applied(&again).await;
        assert_eq!(all.len(), SQLITE_MIGRATIONS.len(), "{url}");
        // Their checksums are filled from the files as they are now.
        assert!(all
            .iter()
            .all(|(_, c)| c.as_deref().is_some_and(|c| c.len() == 64)));
        sqlx::query("UPDATE lifelog_migrations SET checksum = 'edited' WHERE version = 1")
            .execute(&again.pool)
            .await
            .unwrap();
        let third = Db::connect(&url).await.unwrap();
        assert_eq!(applied(&third).await.len(), SQLITE_MIGRATIONS.len());
    }
}
