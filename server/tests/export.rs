//! The readable layer of a SQLite export: tags, one row per measure, attachments, source looks and the
//! `v_event` view, built by the same SQL file as the app's.

use lifelog_server::db::ChangeSet;
use lifelog_server::export::{from_sqlite, to_sqlite, Format};
use serde_json::{json, Value};
use sqlx::any::AnyPoolOptions;
use sqlx::Row;

fn rows(v: Value) -> Vec<serde_json::Map<String, Value>> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|r| r.as_object().unwrap().clone())
        .collect()
}

fn data() -> ChangeSet {
    let stamp = json!({"created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z", "deleted_at": null, "device_id": "d"});
    let mut tile = json!({
        "id": "t1", "name": "Run", "polarity": "good", "display_mode": "frequency", "sort_order": 0,
        "tags": "[\"Sport\",\"Health\"]",
    });
    tile.as_object_mut()
        .unwrap()
        .extend(stamp.as_object().unwrap().clone());
    let mut field =
        json!({"id": "f1", "tile_id": "t1", "name": "Distance", "unit": "km", "sort_order": 0});
    field
        .as_object_mut()
        .unwrap()
        .extend(stamp.as_object().unwrap().clone());
    let event = |id: &str, deleted: Option<&str>, measures: Value| {
        let mut e = json!({
            "id": id, "tile_id": "t1", "occurred_at": "2026-12-01T08:00:00.000Z", "tz_offset": 60,
            "ended_at": "2026-12-01T08:45:00.000Z", "measures": measures.to_string(),
        });
        e.as_object_mut()
            .unwrap()
            .extend(stamp.as_object().unwrap().clone());
        e["deleted_at"] = deleted.map(Value::from).unwrap_or(Value::Null);
        e
    };
    let file = |id: &str, event_id: &str| {
        json!({"id": id, "event_id": event_id, "kind": "trace", "name": "a.gpx", "mime": "application/gpx+xml",
               "size": 3, "sha256": "ab", "thumb": null, "created_at": "2026-12-01T00:00:00.000Z",
               "updated_at": "2026-12-01T00:00:00.000Z", "device_id": "d"})
    };
    ChangeSet {
        tile: rows(json!([tile])),
        tile_field: rows(json!([field])),
        event: rows(json!([
            event("e1", None, json!({"f1": 7.5})),
            event("e2", Some("2026-12-02T00:00:00.000Z"), json!({"f1": 99}))
        ])),
        attachment: rows(json!([file("a1", "e1"), file("a2", "e2")])),
        source_look: rows(
            json!([{"id": "health", "name": "Santé", "icon": "❤️", "updated_at": "x", "device_id": "d"}]),
        ),
        tag_order: rows(
            json!([{"id": "sport", "name": "Sport", "position": 2, "deleted": 0, "updated_at": "x", "device_id": "d"}]),
        ),
        purge: Vec::new(),
    }
}

async fn open(bytes: &[u8]) -> (sqlx::AnyPool, std::path::PathBuf) {
    sqlx::any::install_default_drivers();
    let path = std::env::temp_dir().join(format!("lifelog-test-{}.sqlite", uuid::Uuid::new_v4()));
    std::fs::write(&path, bytes).unwrap();
    let pool = AnyPoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{}", path.display()))
        .await
        .unwrap();
    (pool, path)
}

#[tokio::test]
async fn readable_layer_has_only_live_rows() {
    let bytes = to_sqlite(&data(), "server").await.unwrap();
    let (pool, path) = open(&bytes).await;
    let one = |sql: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query(sql).fetch_one(&pool).await.unwrap() }
    };
    let tags: String =
        one("SELECT group_concat(tag, ',') AS s FROM (SELECT tag FROM tile_tag ORDER BY position)")
            .await
            .get("s");
    assert_eq!(tags, "Sport,Health");
    let m = one("SELECT field, value, count(*) OVER () AS n FROM event_measure").await;
    assert_eq!(m.get::<String, _>("field"), "Distance");
    assert_eq!(m.get::<f64, _>("value"), 7.5);
    assert_eq!(m.get::<i64, _>("n"), 1); // the deleted entry's measure is not there
    assert_eq!(
        one("SELECT count(*) AS n FROM attachment")
            .await
            .get::<i64, _>("n"),
        1
    );
    assert_eq!(
        one("SELECT name FROM source_look")
            .await
            .get::<String, _>("name"),
        "Santé"
    );
    let v = one("SELECT tile, local_time, duration_min, count(*) OVER () AS n FROM v_event").await;
    assert_eq!(v.get::<String, _>("tile"), "Run");
    assert_eq!(v.get::<String, _>("local_time"), "2026-12-01T09:00:00");
    assert_eq!(v.get::<i64, _>("duration_min"), 45);
    assert_eq!(v.get::<i64, _>("n"), 1);
    pool.close().await;
    let _ = std::fs::remove_file(path);

    // The extra tables are ignored on the way back: the data comes back whole.
    let back = from_sqlite(&bytes).await.unwrap();
    assert_eq!((back.tile.len(), back.event.len()), (1, 2));
}

#[tokio::test]
async fn a_trashed_tile_takes_its_files_with_it() {
    let mut d = data();
    d.tile[0].insert("deleted_at".into(), json!("2026-12-02T00:00:00.000Z"));
    let bytes = to_sqlite(&d, "server").await.unwrap();
    let (pool, path) = open(&bytes).await;
    for table in ["attachment", "event_measure", "tile_tag", "v_event"] {
        let n: i64 = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT count(*) AS n FROM {table}"
        )))
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("n");
        assert_eq!(n, 0, "{table}");
    }
    pool.close().await;
    let _ = std::fs::remove_file(path);
}

#[test]
fn formats_are_found_by_name() {
    assert_eq!(Format::parse(None), Some(Format::Json));
    assert_eq!(Format::parse(Some("sqlite")), Some(Format::Sqlite));
    assert_eq!(Format::parse(Some("csv")), None);
    for f in Format::ALL {
        assert!(f.filename("2026-12-11").contains("2026-12-11"));
        assert!(!f.content_type().is_empty());
    }
}

/// A v1-looking file whose view is named to break out of `DROP VIEW "..."`.
async fn hostile_file(view: &str, extra_views: usize) -> Vec<u8> {
    let bytes = to_sqlite(&data(), "server").await.unwrap();
    let path = std::env::temp_dir().join(format!("hostile-{}.sqlite", uuid::Uuid::new_v4()));
    std::fs::write(&path, &bytes).unwrap();
    sqlx::any::install_default_drivers();
    let pool = AnyPoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{}?mode=rwc", path.display()))
        .await
        .unwrap();
    for q in [
        "DROP VIEW v_event".to_string(),
        "ALTER TABLE tile RENAME TO tracker".to_string(),
        format!("CREATE VIEW \"{}\" AS SELECT 1", view.replace('"', "\"\"")),
        // Dropped after the one above: the first statement of the attack finds `v`.
        "CREATE VIEW v AS SELECT 1".to_string(),
    ]
    .into_iter()
    .chain((0..extra_views).map(|i| format!("CREATE VIEW extra{i} AS SELECT 1")))
    {
        sqlx::query(sqlx::AssertSqlSafe(q))
            .execute(&pool)
            .await
            .unwrap();
    }
    pool.close().await;
    let out = std::fs::read(&path).unwrap();
    let _ = std::fs::remove_file(path);
    out
}

#[tokio::test]
async fn a_view_name_cannot_inject_sql_into_an_import() {
    let target = std::env::temp_dir().join(format!("pwned-{}.db", uuid::Uuid::new_v4()));
    let name = format!(
        "v\"; ATTACH DATABASE '{}' AS p; CREATE TABLE p.t (x); --",
        target.display()
    );
    let file = hostile_file(&name, 0).await;
    // The v1 branch drops the file's views by name: the name stays a name.
    let _ = from_sqlite(&file).await;
    assert!(
        !target.exists(),
        "the file's SQL created {}",
        target.display()
    );
}

#[tokio::test]
async fn a_file_with_too_many_schema_objects_is_refused() {
    let file = hostile_file("w", 600).await;
    let err = from_sqlite(&file).await.unwrap_err().to_string();
    assert!(err.contains("not a LifeLog export"), "{err}");
}

#[tokio::test]
async fn files_of_version_1_still_import() {
    // A file from before counters were called tiles: tracker tables, tracker_id, the size under `tile`.
    let bytes = to_sqlite(&data(), "server").await.unwrap();
    let path = std::env::temp_dir().join(format!("v1-{}.sqlite", std::process::id()));
    std::fs::write(&path, &bytes).unwrap();
    sqlx::any::install_default_drivers();
    let pool = AnyPoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{}?mode=rwc", path.display()))
        .await
        .unwrap();
    for view in ["v_event"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DROP VIEW {view}")))
            .execute(&pool)
            .await
            .unwrap();
    }
    for q in [
        "ALTER TABLE tile RENAME COLUMN size TO tile",
        "ALTER TABLE tile RENAME TO tracker",
        "ALTER TABLE tile_field RENAME COLUMN tile_id TO tracker_id",
        "ALTER TABLE tile_field RENAME TO tracker_field",
        "ALTER TABLE event RENAME COLUMN tile_id TO tracker_id",
    ] {
        sqlx::query(q).execute(&pool).await.unwrap();
    }
    pool.close().await;
    let old = std::fs::read(&path).unwrap();
    let _ = std::fs::remove_file(path);

    let back = from_sqlite(&old).await.unwrap();
    assert_eq!(
        (back.tile.len(), back.tile_field.len(), back.event.len()),
        (1, 1, 2)
    );
    assert_eq!(back.event[0]["tile_id"], "t1");
    assert!(back.tile[0].contains_key("size"));

    let json = json!({
        "format": "lifelog", "schema_version": 1,
        "trackers": [{"id": "t1", "name": "Run", "tile": "wide"}],
        "tracker_fields": [{"id": "f1", "tracker_id": "t1", "name": "Distance"}],
        "events": [{"id": "e1", "tracker_id": "t1"}],
    });
    let back = lifelog_server::export::from_json(&json).unwrap();
    assert_eq!(back.tile[0]["size"], "wide");
    assert_eq!(back.tile_field[0]["tile_id"], "t1");
    assert_eq!(back.event[0]["tile_id"], "t1");
}

#[tokio::test]
async fn json_from_the_rename_builds_says_version_1_but_has_tiles() {
    let json = json!({
        "format": "lifelog", "schema_version": 1,
        "tiles": [{"id": "t1", "name": "Run", "size": "wide"}],
        "tile_fields": [{"id": "f1", "tile_id": "t1", "name": "Distance"}],
        "events": [{"id": "e1", "tile_id": "t1"}],
    });
    let back = lifelog_server::export::from_json(&json).unwrap();
    assert_eq!(back.tile[0]["size"], "wide");
    assert_eq!(back.tile_field[0]["tile_id"], "t1");
    assert_eq!(back.event[0]["tile_id"], "t1");
}

/// ADR 0041: the user's settings go out with the data and come back with it, so that moving from
/// the GitHub Pages version to a server (or restoring a backup) loses neither.
#[tokio::test]
async fn settings_survive_a_sqlite_export_and_a_json_export() {
    let bytes = to_sqlite(&data(), "srv").await.unwrap();
    let back = from_sqlite(&bytes).await.unwrap();
    assert_eq!(back.source_look, data().source_look);
    assert_eq!(back.tag_order, data().tag_order);

    let back =
        lifelog_server::export::from_json(&lifelog_server::export::to_json(&data())).unwrap();
    assert_eq!(back.source_look, data().source_look);
    assert_eq!(back.tag_order, data().tag_order);
}

#[tokio::test]
async fn files_made_before_the_settings_were_exported_still_import() {
    // A readable `source_look` with no stamp is not data: leave it.
    let mut old = data();
    old.source_look.clear();
    old.tag_order.clear();
    let bytes = to_sqlite(&old, "srv").await.unwrap();
    let (pool, path) = open(&bytes).await;
    for q in [
        "DROP TABLE source_look",
        "DROP TABLE tag_order",
        "CREATE TABLE source_look (id TEXT PRIMARY KEY, name TEXT, icon TEXT)",
        "INSERT INTO source_look VALUES ('health', 'Santé', '❤️')",
    ] {
        sqlx::query(q).execute(&pool).await.unwrap();
    }
    pool.close().await;
    let back = from_sqlite(&std::fs::read(&path).unwrap()).await.unwrap();
    let _ = std::fs::remove_file(path);
    assert_eq!(back.tile.len(), 1);
    assert!(back.source_look.is_empty() && back.tag_order.is_empty());

    let json = json!({"format": "lifelog", "schema_version": 2, "tiles": [], "tile_fields": [], "events": []});
    let back = lifelog_server::export::from_json(&json).unwrap();
    assert!(back.source_look.is_empty() && back.tag_order.is_empty());
}
