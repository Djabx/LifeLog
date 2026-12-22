//! Events that came from outside (a forge, a calendar, a connector), found by their `source`:
//! what a removal can move to the trash, and what the user erased for good.

use crate::db::{ChangeSet, Db, Row};
use crate::iso;
use crate::AppState;
use anyhow::Result;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row as _;
use std::collections::HashSet;

/// What a removal asks: `?entries=trash` also moves to the trash what came from it,
/// otherwise the events stay.
#[derive(Deserialize, Default)]
pub struct Removal {
    #[serde(default)]
    pub entries: Option<String>,
}

impl Removal {
    pub fn trash(&self) -> bool {
        self.entries.as_deref() == Some("trash")
    }
}

/// The `source` of an event, as JSON.
pub(crate) fn source_of(row: &Row) -> Option<Value> {
    serde_json::from_str(row.get("source")?.as_str()?).ok()
}

impl AppState {
    /// Moves to the trash the live events whose `source` matches (all the tiles, or one).
    /// No webhook is called. Returns how many went.
    pub async fn trash_sourced(
        &self,
        user_id: &str,
        tile_id: Option<&str>,
        from: impl Fn(&Value) -> bool,
    ) -> Result<usize> {
        let now_s = iso(Utc::now());
        let mut out = ChangeSet::default();
        for mut row in self.db.sourced_events(user_id, tile_id).await? {
            if source_of(&row).is_some_and(|s| from(&s)) {
                row.insert("deleted_at".into(), json!(now_s));
                row.insert("updated_at".into(), json!(self.hlc.now()));
                row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                out.event.push(row);
            }
        }
        let n = out.event.len();
        if n > 0 {
            self.db.apply_with(user_id, &out, false).await?;
        }
        Ok(n)
    }
}

impl Db {
    /// Whether a link of `connector` feeds this tile.
    pub async fn tile_fed_by(&self, user_id: &str, tile_id: &str, connector: &str) -> Result<bool> {
        Ok(sqlx::query(
            "SELECT id FROM connector_link WHERE user_id = $1 AND tile_id = $2 AND connector = $3 LIMIT 1",
        )
        .bind(user_id)
        .bind(tile_id)
        .bind(connector)
        .fetch_optional(&self.pool)
        .await?
        .is_some())
    }

    /// Live events that came from outside, of one tile or of all.
    pub async fn sourced_events(&self, user_id: &str, tile_id: Option<&str>) -> Result<Vec<Row>> {
        let mut sql =
            "SELECT * FROM event WHERE user_id = $1 AND source IS NOT NULL AND deleted_at IS NULL"
                .to_string();
        if tile_id.is_some() {
            sql.push_str(" AND tile_id = $2");
        }
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
        if let Some(t) = tile_id {
            q = q.bind(t);
        }
        let rows = q.fetch_all(&self.pool).await?;
        rows.iter().map(|r| crate::db::decode("event", r)).collect()
    }

    /// The newest stamp among the erasures in force: a lift must be newer than it to win.
    pub async fn erasure_stamp(&self, user_id: &str) -> Result<Option<String>> {
        let row = sqlx::query(
            "SELECT MAX(updated_at) AS at FROM purge WHERE user_id = $1 AND tbl = 'event' AND lifted = 0",
        )
        .bind(user_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(row.try_get::<Option<String>, _>("at")?)
    }

    /// The events the user erased for good (the ids the server remembers).
    pub async fn purged_event_ids(&self, user_id: &str) -> Result<HashSet<String>> {
        let rows =
            sqlx::query("SELECT id FROM purge WHERE user_id = $1 AND tbl = 'event' AND lifted = 0")
                .bind(user_id)
                .fetch_all(&self.pool)
                .await?;
        rows.iter()
            .map(|r| Ok(r.try_get::<String, _>("id")?))
            .collect()
    }

    /// Whether any of these rows was erased for good.
    pub async fn erased(&self, user_id: &str, ids: &[&str]) -> Result<bool> {
        for id in ids {
            let found =
                sqlx::query("SELECT id FROM purge WHERE user_id = $1 AND id = $2 AND lifted = 0")
                    .bind(user_id)
                    .bind(*id)
                    .fetch_optional(&self.pool)
                    .await?;
            if found.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
