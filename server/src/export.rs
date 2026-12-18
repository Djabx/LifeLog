//! Export / import files: SQLite (identical to the PWA) and JSON.

use crate::db::{sanitize, ChangeSet, Row};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use sqlx::any::AnyPoolOptions;
use sqlx::Row as _;

/// 2: counters are called tiles (tables, columns and keys). Version 1 files still import.
pub const SCHEMA_VERSION: i64 = 2;
const EXPORT_SCHEMA: &str = include_str!("export_schema.sql");
/// The readable layer of an export (tags, one row per measure, attachments, a view): the very file
/// the app runs (`exports/derived.sql`, no copy), so both produce the same layout. Importers ignore it.
const EXPORT_DERIVED: &str = include_str!("../../exports/derived.sql");

/// The tables an export file carries as data, and an import reads: the tiles, their fields and
/// entries, and the user's own settings (the names and icons of sources, the order of tags).
/// Attachments are rows of the readable layer only: their content is in the `.zip` archive.
pub const EXPORT_TABLES: [&str; 5] = ["tile", "tile_field", "event", "source_look", "tag_order"];

/// A way to take the account's data out. Adding one is adding a variant here and in `ALL`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Json,
    Sqlite,
}

impl Format {
    pub const ALL: [Format; 2] = [Format::Json, Format::Sqlite];

    /// The `format` query parameter (`json` when absent).
    pub fn parse(name: Option<&str>) -> Option<Format> {
        let name = name.unwrap_or("json");
        Self::ALL.into_iter().find(|f| f.name() == name)
    }

    pub fn name(self) -> &'static str {
        match self {
            Format::Json => "json",
            Format::Sqlite => "sqlite",
        }
    }

    pub fn content_type(self) -> &'static str {
        match self {
            Format::Json => "application/json",
            Format::Sqlite => "application/vnd.sqlite3",
        }
    }

    pub fn filename(self, date: &str) -> String {
        match self {
            Format::Json => format!("lifelog-{date}.json"),
            Format::Sqlite => format!("lifelog-{date}.lifelog.sqlite"),
        }
    }

    pub async fn render(self, data: &ChangeSet) -> Result<Vec<u8>> {
        match self {
            Format::Json => Ok(serde_json::to_vec(&to_json(data))?),
            Format::Sqlite => to_sqlite(data, crate::hlc::SERVER_DEVICE).await,
        }
    }
}

fn temp_path() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("lifelog-{}.sqlite", uuid::Uuid::new_v4()))
}

/// Removes the server-only columns, keeps the client format.
fn client_row(table: &str, r: &Row) -> Row {
    sanitize(table, r).unwrap_or_else(|| r.clone())
}

pub fn to_json(data: &ChangeSet) -> Value {
    let events: Vec<Value> = data
        .event
        .iter()
        .map(|e| {
            let mut e = client_row("event", e);
            if let Some(Value::String(m)) = e.get("measures").cloned() {
                e.insert(
                    "measures".into(),
                    serde_json::from_str(&m).unwrap_or(Value::Null),
                );
            }
            Value::Object(e)
        })
        .collect();
    json!({
        "format": "lifelog",
        "schema_version": SCHEMA_VERSION,
        "exported_at": crate::db::now(),
        "tiles": data.tile.iter().map(|r| client_row("tile", r)).collect::<Vec<_>>(),
        "tile_fields": data.tile_field.iter().map(|r| client_row("tile_field", r)).collect::<Vec<_>>(),
        "events": events,
        "source_looks": data.source_look.iter().map(|r| client_row("source_look", r)).collect::<Vec<_>>(),
        "tag_orders": data.tag_order.iter().map(|r| client_row("tag_order", r)).collect::<Vec<_>>(),
    })
}

pub fn from_json(v: &Value) -> Result<ChangeSet> {
    if v.get("format").and_then(Value::as_str) != Some("lifelog") {
        bail!("this file is not a LifeLog export");
    }
    if v.get("schema_version").and_then(Value::as_i64).unwrap_or(0) > SCHEMA_VERSION {
        bail!("this file comes from a newer version of LifeLog");
    }
    // Files of version 1 say tracker where we say tile, and keep the tile size under `tile`.
    // Builds made while the rename was under way wrote `tiles` but still said version 1: the keys
    // decide, not the version.
    let old = v.get("schema_version").and_then(Value::as_i64).unwrap_or(0) < 2
        && v.get("tiles").is_none()
        && v.get("trackers").is_some();
    let rows = |k: &str, legacy: &str| -> Vec<Row> {
        v.get(if old { legacy } else { k })
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|x| x.as_object().cloned()).collect())
            .unwrap_or_default()
    };
    let upgrade = |mut rows: Vec<Row>, size: bool| -> Vec<Row> {
        if old {
            for r in &mut rows {
                if let Some(x) = r.remove("tracker_id") {
                    r.insert("tile_id".into(), x);
                }
                if size {
                    if let Some(x) = r.remove("tile") {
                        r.insert("size".into(), x);
                    }
                }
            }
        }
        rows
    };
    Ok(ChangeSet {
        tile: upgrade(rows("tiles", "trackers"), true),
        tile_field: upgrade(rows("tile_fields", "tracker_fields"), false),
        event: upgrade(rows("events", "events"), false),
        attachment: Vec::new(),
        // Files made before the settings were exported have neither key: nothing to restore.
        source_look: rows("source_looks", "source_looks"),
        tag_order: rows("tag_orders", "tag_orders"),
        purge: Vec::new(),
    })
}

async fn open(path: &std::path::Path) -> Result<sqlx::AnyPool> {
    sqlx::any::install_default_drivers();
    Ok(AnyPoolOptions::new()
        .max_connections(1)
        .connect(&format!("sqlite://{}?mode=rwc", path.display()))
        .await?)
}

/// Most tables, views, indexes and triggers an imported file may hold (an export has about 30).
const MAX_SCHEMA_OBJECTS: i64 = 500;

/// Opens a file someone else made. Its schema is not trusted (views and triggers cannot call
/// functions that touch the outside), and it cannot grow while the server works on its copy.
async fn open_untrusted(path: &std::path::Path) -> Result<sqlx::AnyPool> {
    sqlx::any::install_default_drivers();
    let pool = AnyPoolOptions::new()
        .max_connections(1)
        .after_connect(|conn, _| {
            Box::pin(async move {
                for p in [
                    "PRAGMA trusted_schema = OFF",
                    "PRAGMA max_page_count = 65536",
                ] {
                    sqlx::query(p).execute(&mut *conn).await?;
                }
                Ok(())
            })
        })
        .connect(&format!("sqlite://{}?mode=rwc", path.display()))
        .await?;
    let objects: i64 = sqlx::query("SELECT count(*) AS n FROM sqlite_master")
        .fetch_one(&pool)
        .await
        .map_err(|_| anyhow!("this file is not a LifeLog export"))?
        .get("n");
    if objects > MAX_SCHEMA_OBJECTS {
        bail!("this file is not a LifeLog export");
    }
    Ok(pool)
}

/// A name as an SQL identifier: between double quotes, a quote inside doubled.
fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

pub async fn to_sqlite(data: &ChangeSet, device_id: &str) -> Result<Vec<u8>> {
    let path = temp_path();
    let result = async {
        let pool = open(&path).await?;
        for stmt in EXPORT_SCHEMA
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            sqlx::query(stmt)
                .execute(&pool)
                .await
                .with_context(|| stmt.to_string())?;
        }
        for (k, v) in [
            ("schema_version", SCHEMA_VERSION.to_string()),
            ("app_version", env!("CARGO_PKG_VERSION").to_string()),
            ("exported_at", crate::db::now()),
            ("device_id", device_id.to_string()),
            ("created_at", crate::db::now()),
        ] {
            sqlx::query("INSERT INTO meta (key, value) VALUES ($1, $2)")
                .bind(k)
                .bind(v)
                .execute(&pool)
                .await?;
        }
        let mut tx = pool.begin().await?;
        for table in EXPORT_TABLES {
            for raw in data.table(table) {
                let row = client_row(table, raw);
                let cols: Vec<&String> = row.keys().collect();
                let sql = format!(
                    "INSERT INTO {table} ({}) VALUES ({})",
                    cols.iter()
                        .map(|c| c.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                    (1..=cols.len())
                        .map(|i| format!("${i}"))
                        .collect::<Vec<_>>()
                        .join(", ")
                );
                let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()));
                for c in &cols {
                    q = match &row[*c] {
                        Value::Null => q.bind(None::<String>),
                        Value::String(s) => q.bind(s.clone()),
                        Value::Number(n) if n.is_i64() => q.bind(n.as_i64()),
                        Value::Number(n) => q.bind(n.as_f64()),
                        other => q.bind(other.to_string()),
                    };
                }
                q.execute(&mut *tx).await?;
            }
        }
        tx.commit().await?;
        for stmt in EXPORT_DERIVED
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            sqlx::query(sqlx::AssertSqlSafe(stmt))
                .execute(&pool)
                .await
                .with_context(|| stmt.to_string())?;
        }
        write_extras(&pool, data).await?;
        pool.close().await;
        Ok::<_, anyhow::Error>(std::fs::read(&path)?)
    }
    .await;
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
    let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    result
}

/// Attachments (their rows, not their content), which the readable layer cannot derive. Only the files of live entries.
async fn write_extras(pool: &sqlx::AnyPool, data: &ChangeSet) -> Result<()> {
    // What counts as live is decided once, by the view of the shared SQL file.
    let live: std::collections::HashSet<String> = sqlx::query("SELECT id FROM v_event")
        .fetch_all(pool)
        .await?
        .iter()
        .map(|r| r.get::<String, _>("id"))
        .collect();
    let text = |r: &Row, k: &str| r.get(k).and_then(Value::as_str).map(str::to_string);
    let mut tx = pool.begin().await?;
    for a in &data.attachment {
        let Some(event_id) = text(a, "event_id").filter(|id| live.contains(id)) else {
            continue;
        };
        sqlx::query("INSERT INTO attachment VALUES ($1, $2, $3, $4, $5, $6, $7, $8)")
            .bind(text(a, "id"))
            .bind(event_id)
            .bind(text(a, "kind"))
            .bind(text(a, "name"))
            .bind(text(a, "mime"))
            .bind(a.get("size").and_then(Value::as_i64))
            .bind(text(a, "sha256"))
            .bind(text(a, "created_at"))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

pub async fn from_sqlite(bytes: &[u8]) -> Result<ChangeSet> {
    let path = temp_path();
    std::fs::write(&path, bytes)?;
    let result = async {
        let pool = open_untrusted(&path).await?;
        let tables: Vec<String> =
            sqlx::query("SELECT name FROM sqlite_master WHERE type = 'table'")
                .fetch_all(&pool)
                .await?
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        let mut tables = tables;
        if tables.iter().any(|t| t == "tracker") && !tables.iter().any(|t| t == "tile") {
            // A file of version 1: say tile where it says tracker, in its own copy.
            for r in sqlx::query("SELECT name FROM sqlite_master WHERE type = 'view'")
                .fetch_all(&pool)
                .await?
            {
                let v: String = r.get("name");
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "DROP VIEW {}",
                    quote_ident(&v)
                )))
                .execute(&pool)
                .await?;
            }
            for q in [
                "ALTER TABLE tracker RENAME TO tile",
                "ALTER TABLE tile RENAME COLUMN tile TO size",
                "ALTER TABLE tracker_field RENAME TO tile_field",
                "ALTER TABLE tile_field RENAME COLUMN tracker_id TO tile_id",
                "ALTER TABLE event RENAME COLUMN tracker_id TO tile_id",
            ] {
                // A table or a column an old file lacks is simply not there to rename.
                let _ = sqlx::query(q).execute(&pool).await;
            }
            tables = sqlx::query("SELECT name FROM sqlite_master WHERE type = 'table'")
                .fetch_all(&pool)
                .await?
                .iter()
                .map(|r| r.get::<String, _>("name"))
                .collect();
        }
        if !tables.iter().any(|t| t == "tile") || !tables.iter().any(|t| t == "event") {
            bail!("this file is not a LifeLog export");
        }
        if tables.iter().any(|t| t == "meta") {
            if let Some(r) = sqlx::query("SELECT value FROM meta WHERE key = 'schema_version'")
                .fetch_optional(&pool)
                .await?
            {
                let v: String = r.get("value");
                if v.parse::<i64>().unwrap_or(0) > SCHEMA_VERSION {
                    bail!("this file comes from a newer version of LifeLog");
                }
            }
        }
        let mut out = ChangeSet::default();
        for table in EXPORT_TABLES {
            if !tables.iter().any(|t| t == table) {
                continue;
            }
            // Columns present: an older export lacks the columns added since.
            let present: Vec<String> =
                sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA table_info({table})")))
                    .fetch_all(&pool)
                    .await?
                    .iter()
                    .map(|r| r.get::<String, _>("name"))
                    .collect();
            // A file made before the settings were exported has a readable `source_look` (id, name,
            // icon) and no stamp to tell which side is newer: it is not data, leave it.
            if !present.iter().any(|c| c == "updated_at") && !is_data_table(table) {
                continue;
            }
            // Reading as JSON on the SQLite side: types preserved without depending on the driver.
            let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT json_object({}) AS j FROM {table}",
                json_cols(table, &present)
            )))
            .fetch_all(&pool)
            .await?;
            for r in rows {
                let j: String = r.get("j");
                if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&j) {
                    match table {
                        "tile" => out.tile.push(m),
                        "tile_field" => out.tile_field.push(m),
                        "source_look" => out.source_look.push(m),
                        "tag_order" => out.tag_order.push(m),
                        _ => out.event.push(m),
                    }
                }
            }
        }
        pool.close().await;
        Ok(out)
    }
    .await;
    let _ = std::fs::remove_file(&path);
    result
}

/// Tables that have always been data (they were never in the readable layer).
fn is_data_table(table: &str) -> bool {
    !matches!(table, "source_look" | "tag_order")
}

fn json_cols(table: &str, present: &[String]) -> String {
    let cols = crate::db::column_names(table);
    cols.iter()
        .filter(|c| present.iter().any(|p| p == *c))
        .map(|c| format!("'{c}', {c}"))
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn parse_any(bytes: &[u8]) -> Result<Option<Value>> {
    if bytes.starts_with(b"SQLite format 3\0") {
        return Ok(None);
    }
    serde_json::from_slice(bytes)
        .map(Some)
        .context("unknown file format")
}
