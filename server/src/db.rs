//! Database access (PostgreSQL or SQLite) through sqlx's `Any` driver.
//! The SQL is common to both engines (placeholders `$1`, `ON CONFLICT`, `RETURNING`).

use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::any::{AnyPoolOptions, AnyRow};
use sqlx::{AnyPool, Row as _};

pub type Row = Map<String, Value>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Backend {
    Postgres,
    Sqlite,
}

#[derive(Clone, Copy)]
enum Ty {
    Text,
    OptText,
    OptInt,
    Int,
    Real,
}

pub const TABLES: [&str; 3] = ["tile", "tile_field", "event"];

/// Tables that travel through the sync, in the order a client applies them (erasures, which come
/// first, are the seventh synced table: see `SYNCED_TABLES`, checked by `tests/schema.rs`): the
/// ones of the export, the attachments (which the export files do not carry) and the settings.
pub const SYNC_TABLES: [&str; 6] = [
    "tile",
    "tile_field",
    "event",
    "attachment",
    "source_look",
    "tag_order",
];

/// Tables whose rows can be permanently erased (the look of a source is only overwritten).
const PURGE_TABLES: [&str; 4] = ["tile", "tile_field", "event", "attachment"];

/// Permanent erasure: id of the erased row, with no content.
const PURGE_COLUMNS: &[(&str, Ty)] = &[
    ("id", Ty::Text),
    ("tbl", Ty::Text),
    ("updated_at", Ty::Text),
    ("device_id", Ty::Text),
    // 1: the erasure was lifted (the row may come back); 0 or absent: erased.
    ("lifted", Ty::OptInt),
];

fn columns(table: &str) -> &'static [(&'static str, Ty)] {
    use Ty::*;
    match table {
        "tile" => &[
            ("id", Text),
            ("name", Text),
            ("icon", OptText),
            ("color", OptText),
            ("polarity", Text),
            ("display_mode", Text),
            ("goal_kind", OptText),
            ("goal_count", OptInt),
            ("goal_period", OptText),
            ("sort_order", Real),
            ("archived_at", OptText),
            ("achievements", OptInt),
            ("size", OptText),
            ("show_next", OptInt),
            ("span", OptInt),
            ("display", OptText),
            ("manual", OptInt),
            ("grp", OptText),
            ("tags", OptText),
            ("pinned", OptInt),
            ("hide_log", OptInt),
            ("created_at", Text),
            ("updated_at", Text),
            ("deleted_at", OptText),
            ("device_id", Text),
        ],
        "tile_field" => &[
            ("id", Text),
            ("tile_id", Text),
            ("name", Text),
            ("unit", OptText),
            ("sort_order", Real),
            ("created_at", Text),
            ("updated_at", Text),
            ("deleted_at", OptText),
            ("device_id", Text),
        ],
        "event" => &[
            ("id", Text),
            ("tile_id", Text),
            ("occurred_at", Text),
            ("tz_offset", Int),
            ("measures", OptText),
            ("note", OptText),
            ("ended_at", OptText),
            ("source", OptText),
            ("same_as", OptText),
            ("created_at", Text),
            ("updated_at", Text),
            ("deleted_at", OptText),
            ("device_id", Text),
        ],
        "attachment" => &[
            ("id", Text),
            ("event_id", Text),
            ("kind", Text),
            ("name", Text),
            ("mime", Text),
            ("size", Int),
            ("sha256", Text),
            ("thumb", OptText),
            ("created_at", Text),
            ("updated_at", Text),
            ("device_id", Text),
        ],
        "source_look" => &[
            ("id", Text),
            ("name", OptText),
            ("icon", OptText),
            ("updated_at", Text),
            ("device_id", Text),
        ],
        "tag_order" => &[
            ("id", Text),
            ("name", OptText),
            ("position", Int),
            ("deleted", Int),
            ("updated_at", Text),
            ("device_id", Text),
        ],
        "purge" => PURGE_COLUMNS,
        _ => unreachable!("unknown table"),
    }
}

/// The columns of a synced table (or `purge`), in order: the one list the sync, the export and
/// the connectors read. `docs/sync-columns.json`, generated from the migrations, is checked
/// against it by `tests/schema.rs` (ADR 0003).
pub fn column_names(table: &str) -> Vec<&'static str> {
    columns(table).iter().map(|(c, _)| *c).collect()
}

/// A new row written by the server (a connector creating a tile and its measures): every column
/// of `table` empty, then the stamps, then `values`. Connectors never list the columns they leave
/// empty, so a column added later is never forgotten.
pub fn server_row<'a>(
    table: &str,
    created_at: &str,
    updated_at: String,
    values: impl IntoIterator<Item = (&'a str, Value)>,
) -> Row {
    let mut row: Row = column_names(table)
        .into_iter()
        .map(|c| (c.to_string(), Value::Null))
        .collect();
    row.insert("created_at".into(), Value::from(created_at));
    row.insert("updated_at".into(), Value::from(updated_at));
    row.insert("device_id".into(), Value::from(crate::hlc::SERVER_DEVICE));
    for (k, v) in values {
        debug_assert!(row.contains_key(k), "{table} has no column {k}");
        row.insert(k.into(), v);
    }
    row
}

/// Batch of rows, per table.
#[derive(Debug, Default, Clone, Serialize, serde::Deserialize)]
pub struct ChangeSet {
    #[serde(default)]
    pub tile: Vec<Row>,
    #[serde(default)]
    pub tile_field: Vec<Row>,
    #[serde(default)]
    pub event: Vec<Row>,
    /// Files attached to entries (the row only: contents go through `/blobs`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachment: Vec<Row>,
    /// Names and icons of the sources of entries (synced, not exported).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_look: Vec<Row>,
    /// The order of the tags (synced, not exported).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tag_order: Vec<Row>,
    /// Permanent erasures (synced, never exported).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub purge: Vec<Row>,
}

impl ChangeSet {
    pub fn table(&self, t: &str) -> &Vec<Row> {
        match t {
            "tile" => &self.tile,
            "tile_field" => &self.tile_field,
            "purge" => &self.purge,
            "attachment" => &self.attachment,
            "source_look" => &self.source_look,
            "tag_order" => &self.tag_order,
            _ => &self.event,
        }
    }
    fn table_mut(&mut self, t: &str) -> &mut Vec<Row> {
        match t {
            "tile" => &mut self.tile,
            "tile_field" => &mut self.tile_field,
            "purge" => &mut self.purge,
            "attachment" => &mut self.attachment,
            "source_look" => &mut self.source_look,
            "tag_order" => &mut self.tag_order,
            _ => &mut self.event,
        }
    }
    pub fn len(&self) -> usize {
        self.tile.len()
            + self.tile_field.len()
            + self.event.len()
            + self.attachment.len()
            + self.source_look.len()
            + self.tag_order.len()
            + self.purge.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Debug, Default, Serialize, Clone, Copy)]
pub struct MergeSummary {
    pub inserted: u64,
    pub updated: u64,
    pub ignored: u64,
}

/// Normalizes an incoming row: known columns, expected types. `None` if invalid.
pub fn sanitize(table: &str, raw: &Row) -> Option<Row> {
    let mut out = Map::new();
    for (col, ty) in columns(table) {
        let v = raw.get(*col).cloned().unwrap_or(Value::Null);
        let v = match (ty, v) {
            (Ty::Text, Value::String(s)) if !s.is_empty() || *col == "device_id" => {
                Value::String(s)
            }
            (Ty::Text, _) => return None,
            (Ty::OptText, Value::Object(o)) if *col == "measures" => {
                Value::String(Value::Object(o).to_string())
            }
            (Ty::OptText, v @ (Value::String(_) | Value::Null)) => v,
            (Ty::OptText, _) => return None,
            (Ty::Int, Value::Number(n)) => Value::from(n.as_f64()? as i64),
            (Ty::Int, _) => return None,
            (Ty::OptInt, Value::Number(n)) => Value::from(n.as_f64()? as i64),
            (Ty::OptInt, Value::Null) => Value::Null,
            (Ty::OptInt, _) => return None,
            (Ty::Real, Value::Number(n)) => Value::from(n.as_f64()?),
            (Ty::Real, Value::Null) => Value::from(0.0),
            (Ty::Real, _) => return None,
        };
        out.insert((*col).to_string(), v);
    }
    match table {
        "tile" => {
            let ok = |c: &str, allowed: &[&str], opt: bool| match out.get(c) {
                Some(Value::String(s)) => allowed.contains(&s.as_str()),
                Some(Value::Null) | None => opt,
                _ => false,
            };
            if !ok("polarity", &["good", "bad", "neutral"], false)
                || !ok("display_mode", &["abstinence", "frequency"], false)
                || !ok("goal_kind", &["max", "min"], true)
                || !ok("goal_period", &["day", "week", "month"], true)
            {
                return None;
            }
        }
        "purge" => {
            let tbl = out.get("tbl").and_then(|v| v.as_str())?;
            if !PURGE_TABLES.contains(&tbl) {
                return None;
            }
        }
        "source_look" => {
            // A look is a short name and a few characters of icon, never a way to store text.
            let long = |c: &str, max: usize| {
                out.get(c)
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.chars().count() > max)
            };
            if long("name", 60) || long("icon", 16) || long("id", 100) {
                return None;
            }
        }
        "tag_order" => {
            // A tag name and a place in the list, never a way to store text.
            let id = out.get("id").and_then(Value::as_str)?;
            let long_name = out
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(|s| s.chars().count() > 100);
            let deleted = out.get("deleted").and_then(Value::as_i64).unwrap_or(0);
            if id.is_empty()
                || id.chars().count() > 100
                || long_name
                || !(0..=1).contains(&deleted)
                || out.get("position").and_then(Value::as_i64)? < 0
            {
                return None;
            }
        }
        "attachment" => {
            let sha = out.get("sha256").and_then(|v| v.as_str())?;
            if !is_sha256(sha) || out.get("size").and_then(|v| v.as_i64())? < 0 {
                return None;
            }
            if out
                .get("event_id")
                .and_then(|v| v.as_str())
                .is_none_or(str::is_empty)
            {
                return None;
            }
            // A preview is a small data URL: never a way to store a file in a row.
            match out.get("thumb") {
                Some(Value::String(t)) if !t.starts_with("data:image/") || t.len() > 40_000 => {
                    return None
                }
                _ => {}
            }
        }
        "event" => {
            if let Some(Value::String(m)) = out.get("measures") {
                match serde_json::from_str::<Value>(m) {
                    Ok(Value::Object(o)) if o.values().all(|v| v.is_number()) => {}
                    _ => return None,
                }
            }
            let at = out.get("occurred_at").and_then(|v| v.as_str())?;
            chrono::DateTime::parse_from_rfc3339(at).ok()?;
        }
        _ => {}
    }
    Some(out)
}

/// A SHA-256 in lowercase hex: the name of a stored content, and nothing that could leave its folder.
pub fn is_sha256(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Clone)]
pub struct Db {
    pub pool: AnyPool,
    pub backend: Backend,
}

/// A SQL migration: `migrations/<dialect>/NNNN_name.sql`, listed by `build.rs`.
#[derive(Debug, Clone, Copy)]
pub struct Migration {
    /// The file's number.
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

impl Migration {
    /// SHA-256 of the file, in hex: kept when it is applied, to notice a file edited afterwards.
    pub fn checksum(&self) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(self.sql.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
}

include!(concat!(env!("OUT_DIR"), "/migrations.rs"));

impl Db {
    pub async fn connect(url: &str) -> Result<Self> {
        sqlx::any::install_default_drivers();
        let backend = if url.starts_with("postgres") {
            Backend::Postgres
        } else if url.starts_with("sqlite") {
            Backend::Sqlite
        } else {
            anyhow::bail!("LIFELOG_DATABASE_URL must start with postgres:// or sqlite://");
        };
        let mut opts = AnyPoolOptions::new();
        if backend == Backend::Sqlite {
            // SQLite: a single writer, and foreign keys to enable per connection.
            opts = opts.max_connections(1).after_connect(|conn, _| {
                Box::pin(async move {
                    sqlx::query("PRAGMA foreign_keys = ON")
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query("PRAGMA journal_mode = WAL")
                        .execute(&mut *conn)
                        .await?;
                    Ok(())
                })
            });
        } else {
            opts = opts.max_connections(10);
        }
        let pool = opts
            .connect(url)
            .await
            .context("connecting to the database")?;
        let db = Self { pool, backend };
        db.migrate().await?;
        Ok(db)
    }

    async fn migrate(&self) -> Result<()> {
        let mut conn = self.pool.acquire().await?;
        // PostgreSQL: only one process migrates at a time.
        if self.backend == Backend::Postgres {
            sqlx::query("SELECT pg_advisory_lock(7419221)")
                .execute(&mut *conn)
                .await?;
        }
        let result = self.migrate_on(&mut conn).await;
        if self.backend == Backend::Postgres {
            let unlocked = sqlx::query("SELECT pg_advisory_unlock(7419221)")
                .execute(&mut *conn)
                .await;
            // A failed migration's own error says more than a failed unlock.
            result?;
            unlocked?;
            return Ok(());
        }
        result
    }

    async fn migrate_on(&self, conn: &mut sqlx::AnyConnection) -> Result<()> {
        sqlx::query("CREATE TABLE IF NOT EXISTS lifelog_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT)")
            .execute(&mut *conn)
            .await?;
        // A table made before checksums were kept.
        if sqlx::query("SELECT checksum FROM lifelog_migrations LIMIT 1")
            .fetch_optional(&mut *conn)
            .await
            .is_err()
        {
            sqlx::query("ALTER TABLE lifelog_migrations ADD COLUMN checksum TEXT")
                .execute(&mut *conn)
                .await?;
        }
        let done: Vec<(i64, Option<String>)> =
            sqlx::query("SELECT CAST(version AS BIGINT) AS v, checksum FROM lifelog_migrations")
                .fetch_all(&mut *conn)
                .await?
                .iter()
                .map(|r| (r.get::<i64, _>("v"), r.get::<Option<String>, _>("checksum")))
                .collect();
        let list = match self.backend {
            Backend::Postgres => PG_MIGRATIONS,
            Backend::Sqlite => SQLITE_MIGRATIONS,
        };
        for m in list {
            let sum = m.checksum();
            if let Some((_, kept)) = done.iter().find(|(v, _)| *v == m.version) {
                match kept {
                    // Files edited in place on purpose (breaking releases, see README) are not
                    // run again: say it, do not stop.
                    Some(k) if *k != sum => tracing::warn!(
                        "migration {} changed since it was applied (not run again)",
                        m.name
                    ),
                    Some(_) => {}
                    // Applied before checksums were kept: the file as it is now is the baseline.
                    None => {
                        sqlx::query(
                            "UPDATE lifelog_migrations SET checksum = $1 WHERE version = $2",
                        )
                        .bind(&sum)
                        .bind(m.version)
                        .execute(&mut *conn)
                        .await?;
                    }
                }
                continue;
            }
            sqlx::query("BEGIN").execute(&mut *conn).await?;
            // The whole file at once: a `;` in a literal or a trigger body is no statement end.
            let applied = async {
                sqlx::raw_sql(sqlx::AssertSqlSafe(m.sql))
                    .execute(&mut *conn)
                    .await?;
                sqlx::query(
                    "INSERT INTO lifelog_migrations (version, applied_at, checksum) VALUES ($1, $2, $3)",
                )
                .bind(m.version)
                .bind(now())
                .bind(&sum)
                .execute(&mut *conn)
                .await?;
                sqlx::query("COMMIT").execute(&mut *conn).await?;
                Ok::<_, sqlx::Error>(())
            }
            .await;
            if let Err(e) = applied {
                let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
                return Err(anyhow::Error::from(e).context(format!("migration {}", m.name)));
            }
            tracing::info!("migration {} applied", m.name);
        }
        Ok(())
    }

    // ---------- sync ----------

    /// Merges rows (last-writer-wins rule by `updated_at`) and returns the summary.
    /// The outgoing webhooks of the changed events are queued in the same transaction.
    pub async fn apply(&self, user_id: &str, changes: &ChangeSet) -> Result<MergeSummary> {
        self.apply_with(user_id, changes, true).await
    }

    /// [`Self::apply`], calling the outgoing webhooks or not (`notify`).
    pub async fn apply_with(
        &self,
        user_id: &str,
        changes: &ChangeSet,
        notify: bool,
    ) -> Result<MergeSummary> {
        let mut sum = MergeSummary::default();
        let mut events: Vec<crate::outhooks::Change> = Vec::new();
        let mut tx = self.pool.begin().await?;
        // Locks the sequence counter: pushes are serialized, and the order
        // of server_seq follows the commit order (no row « skipped » on pull).
        sqlx::query("UPDATE seq_counter SET value = value WHERE id = 1")
            .execute(&mut *tx)
            .await?;
        // Erasures first: an erased row never comes back, even a newer one.
        for raw in &changes.purge {
            let Some(row) = sanitize("purge", raw) else {
                sum.ignored += 1;
                continue;
            };
            let s = |c: &str| row[c].as_str().unwrap_or_default().to_string();
            let (id, tbl) = (s("id"), s("tbl"));
            let lifted = i64::from(row["lifted"].as_i64().unwrap_or(0) == 1);
            let seq = next_seq(&mut tx).await?;
            // One row per erased id. A newer row (an erasure again, or a lift) replaces the older
            // one and gets a new sequence number, so that every device hears about it.
            let done = sqlx::query(
                "INSERT INTO purge (user_id, id, tbl, updated_at, device_id, server_seq, lifted) VALUES ($1, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (user_id, id) DO UPDATE SET updated_at = excluded.updated_at, device_id = excluded.device_id, \
                 server_seq = excluded.server_seq, lifted = excluded.lifted WHERE excluded.updated_at > purge.updated_at",
            )
            .bind(user_id)
            .bind(&id)
            .bind(&tbl)
            .bind(s("updated_at"))
            .bind(s("device_id"))
            .bind(seq)
            .bind(lifted)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if done == 0 {
                sum.ignored += 1;
                continue;
            }
            if lifted == 1 {
                // Nothing to delete: the rows may simply come back.
                sum.updated += 1;
                continue;
            }
            if tbl == "event" {
                // Erased for good: not even a pending webhook call keeps a trace of it.
                sqlx::query("DELETE FROM out_delivery WHERE event_id = $1 AND at IS NULL")
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                if notify {
                    let live = sqlx::query(
                        "SELECT tile_id, occurred_at, ended_at, CAST(tz_offset AS BIGINT) AS tz_offset FROM event WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL",
                    )
                    .bind(user_id)
                    .bind(&id)
                    .fetch_optional(&mut *tx)
                    .await?;
                    if let Some(e) = live {
                        let ended: Option<String> = e.get("ended_at");
                        let mut row = Row::new();
                        row.insert("id".into(), json!(id));
                        row.insert("tile_id".into(), json!(e.get::<String, _>("tile_id")));
                        row.insert(
                            "occurred_at".into(),
                            json!(e.get::<String, _>("occurred_at")),
                        );
                        row.insert("ended_at".into(), json!(ended));
                        row.insert("tz_offset".into(), json!(e.get::<i64, _>("tz_offset")));
                        row.insert("updated_at".into(), json!(now()));
                        row.insert("deleted_at".into(), json!(now()));
                        events.push(crate::outhooks::Change {
                            row,
                            prev: Some(crate::outhooks::Prev {
                                deleted: false,
                                ended: ended.is_some(),
                            }),
                        });
                    }
                }
            }
            if tbl == "event" {
                sqlx::query("DELETE FROM attachment WHERE user_id = $1 AND event_id = $2")
                    .bind(user_id)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
            }
            if tbl == "tile" {
                sqlx::query("DELETE FROM attachment WHERE user_id = $1 AND event_id IN (SELECT id FROM event WHERE user_id = $1 AND tile_id = $2)")
                    .bind(user_id)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                // Its calendars and webhooks go with it: nothing of it is left behind.
                for child in [
                    "connector_link",
                    "api_token",
                    "out_hook",
                    "event",
                    "tile_field",
                ] {
                    sqlx::query(sqlx::AssertSqlSafe(format!(
                        "DELETE FROM {child} WHERE user_id = $1 AND tile_id = $2"
                    )))
                    .bind(user_id)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "DELETE FROM {tbl} WHERE user_id = $1 AND id = $2"
            )))
            .bind(user_id)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
            sum.inserted += 1;
        }
        for table in SYNC_TABLES {
            let cols = columns(table);
            let names: Vec<&str> = cols.iter().map(|(c, _)| *c).collect();
            let placeholders: Vec<String> =
                (1..=names.len() + 2).map(|i| format!("${i}")).collect();
            for raw in changes.table(table) {
                let Some(row) = sanitize(table, raw) else {
                    sum.ignored += 1;
                    continue;
                };
                let id = row["id"].as_str().unwrap_or_default();
                let updated_at = row["updated_at"].as_str().unwrap_or_default();
                let parent = row
                    .get("tile_id")
                    .or_else(|| row.get("event_id"))
                    .and_then(Value::as_str)
                    .unwrap_or(id);
                let purged =
                    sqlx::query("SELECT id FROM purge WHERE user_id = $1 AND lifted = 0 AND (id = $2 OR id = $3)")
                        .bind(user_id)
                        .bind(id)
                        .bind(parent)
                        .fetch_optional(&mut *tx)
                        .await?
                        .is_some();
                if purged {
                    sum.ignored += 1;
                    continue;
                }
                let extra = if table == "event" {
                    ", deleted_at, ended_at"
                } else {
                    ""
                };
                let found = sqlx::query(sqlx::AssertSqlSafe(format!(
                    "SELECT updated_at{extra} FROM {table} WHERE user_id = $1 AND id = $2"
                )))
                .bind(user_id)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
                let current: Option<String> =
                    found.as_ref().map(|r| r.get::<String, _>("updated_at"));
                let prev =
                    found
                        .as_ref()
                        .filter(|_| table == "event")
                        .map(|r| crate::outhooks::Prev {
                            deleted: r.get::<Option<String>, _>("deleted_at").is_some(),
                            ended: r.get::<Option<String>, _>("ended_at").is_some(),
                        });
                if matches!(&current, Some(c) if c.as_str() >= updated_at) {
                    sum.ignored += 1;
                    continue;
                }
                let seq = next_seq(&mut tx).await?;
                // A column the writer left out is kept as stored (an older app does not know
                // it): only the columns present replace the stored ones (ADR 0001).
                let set: Vec<String> = names
                    .iter()
                    .filter(|c| **c != "id" && raw.contains_key(**c))
                    .map(|c| format!("{c} = excluded.{c}"))
                    .chain(std::iter::once(
                        "server_seq = excluded.server_seq".to_string(),
                    ))
                    .collect();
                let sql = format!(
                    "INSERT INTO {table} (user_id, {}, server_seq) VALUES ({}) ON CONFLICT (user_id, id) DO UPDATE SET {}",
                    names.join(", "),
                    placeholders.join(", "),
                    set.join(", ")
                );
                let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).bind(user_id);
                for (col, ty) in cols {
                    let v = &row[*col];
                    q = match ty {
                        Ty::Text | Ty::OptText => q.bind(v.as_str().map(str::to_string)),
                        Ty::Int | Ty::OptInt => q.bind(v.as_i64()),
                        Ty::Real => q.bind(v.as_f64()),
                    };
                }
                q.bind(seq).execute(&mut *tx).await?;
                if notify && table == "event" {
                    events.push(crate::outhooks::Change {
                        row: row.clone(),
                        prev,
                    });
                }
                if current.is_some() {
                    sum.updated += 1;
                } else {
                    sum.inserted += 1;
                }
            }
        }
        if !events.is_empty() {
            crate::outhooks::enqueue(&mut tx, user_id, &events).await?;
        }
        tx.commit().await?;
        Ok(sum)
    }

    /// The user's rows with `server_seq > cursor`, in sequence order.
    pub async fn changes_since(
        &self,
        user_id: &str,
        cursor: i64,
        limit: i64,
    ) -> Result<(ChangeSet, i64, bool)> {
        let mut all: Vec<(i64, &str, Row)> = Vec::new();
        let mut truncated = false;
        // Erasures first, then the tables in the order a client applies them.
        for table in std::iter::once("purge").chain(SYNC_TABLES) {
            let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT * FROM {table} WHERE user_id = $1 AND server_seq > $2 ORDER BY server_seq LIMIT $3"
            )))
            .bind(user_id)
            .bind(cursor)
            .bind(limit + 1)
            .fetch_all(&self.pool)
            .await?;
            if rows.len() as i64 > limit {
                truncated = true;
            }
            for r in rows.iter().take(limit as usize) {
                let seq: i64 = r.get("server_seq");
                all.push((seq, table, decode(table, r)?));
            }
        }
        all.sort_by_key(|(s, _, _)| *s);
        let has_more = truncated || all.len() as i64 > limit;
        all.truncate(limit as usize);
        let new_cursor = all.last().map(|(s, _, _)| *s).unwrap_or(cursor);
        let mut out = ChangeSet::default();
        for (_, table, row) in all {
            out.table_mut(table).push(row);
        }
        Ok((out, new_cursor, has_more))
    }

    /// All the user's rows (export).
    pub async fn snapshot(&self, user_id: &str) -> Result<ChangeSet> {
        let mut out = ChangeSet::default();
        for table in SYNC_TABLES {
            let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT * FROM {table} WHERE user_id = $1 ORDER BY server_seq"
            )))
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
            for r in &rows {
                out.table_mut(table).push(decode(table, r)?);
            }
        }
        Ok(out)
    }

    pub async fn tile_exists(&self, user_id: &str, tile_id: &str) -> Result<bool> {
        Ok(
            sqlx::query(
                "SELECT id FROM tile WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL",
            )
            .bind(user_id)
            .bind(tile_id)
            .fetch_optional(&self.pool)
            .await?
            .is_some(),
        )
    }

    /// Whether a tile records periods (start and end); `None` if it does not exist.
    pub async fn tile_span(&self, user_id: &str, tile_id: &str) -> Result<Option<bool>> {
        Ok(sqlx::query(
            "SELECT span FROM tile WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL",
        )
        .bind(user_id)
        .bind(tile_id)
        .fetch_optional(&self.pool)
        .await?
        .map(|r| {
            r.try_get::<Option<i64>, _>("span")
                .ok()
                .flatten()
                .unwrap_or(0)
                != 0
        }))
    }

    /// The running period of a span tile: the latest started event without an end.
    pub async fn running_span(
        &self,
        user_id: &str,
        tile_id: &str,
        now: &str,
    ) -> Result<Option<Row>> {
        let row = sqlx::query(
            "SELECT * FROM event WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL \
             AND ended_at IS NULL AND occurred_at <= $3 ORDER BY occurred_at DESC LIMIT 1",
        )
        .bind(user_id)
        .bind(tile_id)
        .bind(now)
        .fetch_optional(&self.pool)
        .await?;
        row.map(|r| decode("event", &r)).transpose()
    }

    /// Measure fields of a tile: (id, name).
    pub async fn tile_fields(&self, user_id: &str, tile_id: &str) -> Result<Vec<(String, String)>> {
        Ok(sqlx::query("SELECT id, name FROM tile_field WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL")
            .bind(user_id)
            .bind(tile_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| (r.get::<String, _>("id"), r.get::<String, _>("name")))
            .collect())
    }
}

async fn next_seq(tx: &mut sqlx::Transaction<'_, sqlx::Any>) -> Result<i64> {
    Ok(
        sqlx::query("UPDATE seq_counter SET value = value + 1 WHERE id = 1 RETURNING value")
            .fetch_one(&mut **tx)
            .await?
            .get::<i64, _>("value"),
    )
}

pub fn decode(table: &str, r: &AnyRow) -> Result<Row> {
    let mut out = Map::new();
    for (col, ty) in columns(table) {
        let v = match ty {
            Ty::Text | Ty::OptText => r
                .try_get::<Option<String>, _>(*col)?
                .map(Value::from)
                .unwrap_or(Value::Null),
            Ty::Int | Ty::OptInt => r
                .try_get::<Option<i64>, _>(*col)?
                .map(Value::from)
                .unwrap_or(Value::Null),
            Ty::Real => r
                .try_get::<Option<f64>, _>(*col)?
                .map(Value::from)
                .unwrap_or(Value::Null),
        };
        out.insert((*col).to_string(), v);
    }
    Ok(out)
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
