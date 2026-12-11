//! What follows a tracker when it is merged into another one.
//!
//! Merging counters happens in the app (the entries move, the sources go to the trash). The links
//! that feed them live here: connector links, forge links, linked calendars and the Lichess
//! counters. After a merge they must feed the counter that was kept, or the next reading would
//! fill the trashed ones.

use crate::auth::require_user;
use crate::db::Db;
use crate::error::{AppError, Coded};
use crate::AppState;
use anyhow::Result;
use axum::extract::State;
use axum::Json;
use axum_extra::extract::CookieJar;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row as _;

/// What a merge did to the links.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
pub struct MergedLinks {
    /// Links now feeding the kept counter.
    pub moved: usize,
    /// Links left on the trashed counter because the kept one already has the same stream of the
    /// same account.
    pub duplicates: usize,
    /// Links left on the trashed counter: a counter follows forges or calendars, never both.
    pub skipped: usize,
    /// What was moved, to put it back (`POST /trackers/unmerge-links`).
    pub moves: Vec<Move>,
}

/// A link that moved from a counter to the kept one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Move {
    /// `connector_link`, `forge_link`, `calendar_feed` or `lichess_account`.
    pub table: String,
    /// The column that holds the counter (`tracker_id`, or one of the two of a Lichess account).
    pub col: String,
    pub id: String,
    /// The counter it fed before.
    pub from: String,
}

/// The tables whose rows a move can touch, and the column that holds the counter.
fn column_of(table: &str) -> Option<&'static [&'static str]> {
    match table {
        "connector_link" | "forge_link" | "calendar_feed" => Some(&["tracker_id"]),
        "lichess_account" => Some(&["games_tracker", "puzzles_tracker"]),
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
pub struct Body {
    pub target: String,
    pub sources: Vec<String>,
}

impl Db {
    /// Puts links back where a merge took them from. A link that is not on the kept counter any
    /// more (moved again meanwhile) is left alone. Returns how many went back.
    pub async fn unmerge_tracker_links(
        &self,
        user_id: &str,
        target: &str,
        moves: &[Move],
    ) -> Result<usize> {
        let mut back = 0;
        let mut tx = self.pool.begin().await?;
        // The counters it goes back to must be the user's own (trashed ones included).
        for m in moves {
            let own = sqlx::query("SELECT id FROM tracker WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(&m.from)
                .fetch_optional(&mut *tx)
                .await?
                .is_some();
            // Only a table and a column a merge can touch.
            if !own || !column_of(&m.table).is_some_and(|c| c.contains(&m.col.as_str())) {
                continue;
            }
            back += sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE {} SET {} = $1 WHERE user_id = $2 AND id = $3 AND {} = $4",
                m.table, m.col, m.col
            )))
            .bind(&m.from)
            .bind(user_id)
            .bind(&m.id)
            .bind(target)
            .execute(&mut *tx)
            .await?
            .rows_affected() as usize;
        }
        tx.commit().await?;
        Ok(back)
    }

    /// Makes the links of `sources` feed `target`. A link whose twin (same account, same
    /// settings) is already on `target` stays where it is. Idempotent.
    pub async fn merge_tracker_links(
        &self,
        user_id: &str,
        target: &str,
        sources: &[String],
    ) -> Result<MergedLinks> {
        let mut out = MergedLinks::default();
        let mut tx = self.pool.begin().await?;
        // The kind of outside data the kept counter follows, if any.
        let mut kind: Option<&str> = None;
        for (table, k) in [("calendar_feed", "calendar"), ("forge_link", "forge")] {
            let found = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT id FROM {table} WHERE user_id = $1 AND tracker_id = $2 LIMIT 1"
            )))
            .bind(user_id)
            .bind(target)
            .fetch_optional(&mut *tx)
            .await?;
            if found.is_some() {
                kind = Some(k);
            }
        }
        for src in sources.iter().filter(|s| s.as_str() != target) {
            // (table, columns that make two links the same stream, the kind it brings)
            for (table, same, brings) in [
                ("connector_link", &["account_id", "settings"][..], None),
                ("forge_link", &["account_id", "emails"][..], Some("forge")),
                (
                    "calendar_feed",
                    &[
                        "kind",
                        "COALESCE(account_id, '')",
                        "hint",
                        "COALESCE(settings, '')",
                    ][..],
                    Some("calendar"),
                ),
            ] {
                let sql = format!(
                    "SELECT id, {} AS k FROM {table} WHERE user_id = $1 AND tracker_id = $2",
                    same.iter()
                        .map(|c| format!("CAST({c} AS TEXT)"))
                        .collect::<Vec<_>>()
                        .join(" || '\u{1f}' || ")
                );
                let mut have: Vec<String> = sqlx::query(sqlx::AssertSqlSafe(sql.clone()))
                    .bind(user_id)
                    .bind(target)
                    .fetch_all(&mut *tx)
                    .await?
                    .iter()
                    .map(|r| normal(&r.get::<String, _>("k")))
                    .collect();
                let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
                    .bind(user_id)
                    .bind(src)
                    .fetch_all(&mut *tx)
                    .await?;
                for r in rows {
                    let (id, k): (String, String) = (r.get("id"), r.get("k"));
                    let k = normal(&k);
                    if have.contains(&k) {
                        // Left where it is: it keeps feeding the trashed counter, nothing is lost
                        // and undoing the merge has nothing to put back.
                        out.duplicates += 1;
                        continue;
                    }
                    if let Some(b) = brings {
                        if kind.is_some_and(|have| have != b) {
                            out.skipped += 1;
                            continue;
                        }
                        kind = Some(b);
                    }
                    sqlx::query(sqlx::AssertSqlSafe(format!(
                        "UPDATE {table} SET tracker_id = $1 WHERE user_id = $2 AND id = $3"
                    )))
                    .bind(target)
                    .bind(user_id)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                    have.push(k);
                    out.moved += 1;
                    out.moves.push(Move {
                        table: table.into(),
                        col: "tracker_id".into(),
                        id,
                        from: src.clone(),
                    });
                }
            }
            for col in ["games_tracker", "puzzles_tracker"] {
                let ids = sqlx::query(sqlx::AssertSqlSafe(format!(
                    "SELECT id FROM lichess_account WHERE user_id = $1 AND {col} = $2"
                )))
                .bind(user_id)
                .bind(src)
                .fetch_all(&mut *tx)
                .await?;
                for r in ids {
                    let id: String = r.get("id");
                    sqlx::query(sqlx::AssertSqlSafe(format!(
                        "UPDATE lichess_account SET {col} = $1 WHERE user_id = $2 AND id = $3"
                    )))
                    .bind(target)
                    .bind(user_id)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await?;
                    out.moved += 1;
                    out.moves.push(Move {
                        table: "lichess_account".into(),
                        col: col.into(),
                        id,
                        from: src.clone(),
                    });
                }
            }
        }
        tx.commit().await?;
        Ok(out)
    }
}

/// Settings are JSON text: two spellings of the same object are the same stream.
fn normal(k: &str) -> String {
    k.split('\u{1f}')
        .map(|p| match serde_json::from_str::<Value>(p) {
            Ok(v @ Value::Object(_)) | Ok(v @ Value::Array(_)) => v.to_string(),
            _ => p.to_string(),
        })
        .collect::<Vec<_>>()
        .join("\u{1f}")
}

/// POST /api/v1/trackers/merge-links — `{ target, sources }`: the links of the merged counters
/// feed the kept one from now on.
pub async fn merge(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<Body>,
) -> Result<Json<MergedLinks>, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.db.tracker_exists(&uid, &b.target).await? {
        return Err(Coded::new("tracker.unknown", "unknown tracker (sync first)").into());
    }
    Ok(Json(
        state
            .db
            .merge_tracker_links(&uid, &b.target, &b.sources)
            .await?,
    ))
}

#[derive(Debug, Deserialize)]
pub struct UnmergeBody {
    pub target: String,
    pub moves: Vec<Move>,
}

/// POST /api/v1/trackers/unmerge-links — `{ target, moves }`: puts back what a merge moved.
pub async fn unmerge(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<UnmergeBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let back = state
        .db
        .unmerge_tracker_links(&uid, &b.target, &b.moves)
        .await?;
    Ok(Json(serde_json::json!({ "back": back })))
}
