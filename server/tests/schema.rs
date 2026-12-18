//! One list of synced columns (ADR 0003): `docs/sync-columns.json`, generated from the SQLite
//! migrations by `docs/model-sql.py`, must match the server's sync columns, the tables of every
//! backend and the export file. The app checks the same file against its own lists.

mod common;

use common::*;
use lifelog_server::db::column_names;
use serde_json::Value;
use sqlx::Row;
use std::collections::BTreeMap;

fn expected() -> BTreeMap<String, Vec<String>> {
    let raw = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../docs/sync-columns.json"
    ))
    .expect("docs/sync-columns.json (run python3 docs/model-sql.py)");
    let v: BTreeMap<String, Vec<String>> = serde_json::from_str(&raw).unwrap();
    assert!(v.len() >= 6, "{v:?}");
    v
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

#[test]
fn the_sync_columns_match_the_migrations() {
    for (table, cols) in expected() {
        let ours: Vec<String> = column_names(&table).into_iter().map(String::from).collect();
        assert_eq!(sorted(ours), sorted(cols), "{table}: server sync columns");
    }
}

#[tokio::test]
async fn every_backend_has_the_synced_columns() {
    for (url, state) in backends().await {
        for (table, cols) in expected() {
            let found: Vec<String> = if url.starts_with("sqlite") {
                sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA table_info({table})")))
                    .fetch_all(&state.db.pool)
                    .await
                    .unwrap()
                    .iter()
                    .map(|r| r.get::<String, _>("name"))
                    .collect()
            } else {
                sqlx::query(
                    "SELECT CAST(column_name AS TEXT) AS name FROM information_schema.columns \
                     WHERE table_schema = current_schema() AND table_name = $1",
                )
                .bind(&table)
                .fetch_all(&state.db.pool)
                .await
                .unwrap()
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect()
            };
            let found: Vec<String> = found
                .into_iter()
                .filter(|c| c != "user_id" && c != "server_seq")
                .collect();
            assert_eq!(sorted(found), sorted(cols), "{url} {table}");
        }
    }
}

#[tokio::test]
async fn the_export_file_has_the_synced_columns() {
    let bytes = lifelog_server::export::to_sqlite(&Default::default(), "dev")
        .await
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("e.sqlite");
    std::fs::write(&path, bytes).unwrap();
    sqlx::any::install_default_drivers();
    let pool = sqlx::AnyPool::connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    let all = expected();
    for table in ["tile", "tile_field", "event"] {
        let found: Vec<String> =
            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA table_info({table})")))
                .fetch_all(&pool)
                .await
                .unwrap()
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        assert_eq!(sorted(found), sorted(all[table].clone()), "export {table}");
    }
}

#[test]
fn a_server_row_fills_every_column() {
    let row = lifelog_server::db::server_row(
        "tile",
        "2026-12-14T00:00:00.000Z",
        "1-0000-server".into(),
        [
            ("id", serde_json::json!("t")),
            ("name", serde_json::json!("Run")),
        ],
    );
    let cols: Vec<String> = row.keys().cloned().collect();
    assert_eq!(sorted(cols), sorted(expected()["tile"].clone()));
    assert_eq!(row["device_id"], "server");
    assert_eq!(row["name"], "Run");
    assert_eq!(row["tags"], Value::Null);
}

/// Every table and column, as each backend's migrations make them (names only: the types are
/// written in each dialect).
async fn schema_of(url: &str, state: &lifelog_server::AppState) -> BTreeMap<String, Vec<String>> {
    let tables: Vec<String> = if url.starts_with("sqlite") {
        sqlx::query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_sqlx%'")
            .fetch_all(&state.db.pool)
            .await
            .unwrap()
            .iter()
            .map(|r| r.get::<String, _>("name"))
            .collect()
    } else {
        sqlx::query(
            "SELECT CAST(table_name AS TEXT) AS name FROM information_schema.tables \
             WHERE table_schema = current_schema() AND table_name NOT LIKE '\\_sqlx%'",
        )
        .fetch_all(&state.db.pool)
        .await
        .unwrap()
        .iter()
        .map(|r| r.get::<String, _>("name"))
        .collect()
    };
    let mut out = BTreeMap::new();
    for t in tables {
        let cols: Vec<String> = if url.starts_with("sqlite") {
            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA table_info({t})")))
                .fetch_all(&state.db.pool)
                .await
                .unwrap()
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect()
        } else {
            sqlx::query(
                "SELECT CAST(column_name AS TEXT) AS name FROM information_schema.columns \
                 WHERE table_schema = current_schema() AND table_name = $1",
            )
            .bind(&t)
            .fetch_all(&state.db.pool)
            .await
            .unwrap()
            .iter()
            .map(|r| r.get::<String, _>("name"))
            .collect()
        };
        out.insert(t, sorted(cols));
    }
    out
}

/// The two migration dialects make the same tables with the same columns (ARCH-5).
#[tokio::test]
async fn both_dialects_make_the_same_schema() {
    let all = backends().await;
    if all.len() < 2 {
        return; // PostgreSQL not set (LIFELOG_TEST_PG): nothing to compare
    }
    let sqlite = schema_of(&all[0].0, &all[0].1).await;
    let pg = schema_of(&all[1].0, &all[1].1).await;
    assert!(sqlite.contains_key("event"), "{sqlite:?}");
    assert_eq!(sqlite, pg);
}

/// ADR 0044: the synced tables are listed once. The server's list (plus the erasures), the shared
/// file and the fields of `ChangeSet` name the same tables, so adding one in a single place fails here.
#[test]
fn the_synced_tables_are_the_keys_of_the_shared_file() {
    use lifelog_server::db::{ChangeSet, SYNC_TABLES};
    let mut ours: Vec<String> = SYNC_TABLES.iter().map(|t| t.to_string()).collect();
    ours.push("purge".into());
    let keys: Vec<String> = expected().into_keys().collect();
    assert_eq!(sorted(ours.clone()), sorted(keys));
    for t in &ours {
        // Each table is a field of the change set that counts, reads and writes its rows.
        let c: ChangeSet =
            serde_json::from_value(serde_json::json!({ t: [{ "id": "x" }] })).unwrap();
        assert_eq!(c.len(), 1, "{t}: a field of ChangeSet counted in len()");
        assert_eq!(c.table(t).len(), 1, "{t}: table()");
    }
}
