//! What follows a tile when it is merged into another one.
//!
//! Merging tiles happens in the app (the entries move, the sources go to the trash). The links
//! that feed them live here: connector links (Steam, Lichess, forges…) and linked calendars. After a merge they must feed the tile that was kept, or the next reading would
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
    /// Links now feeding the kept tile.
    pub moved: usize,
    /// Links left on the trashed tile because the kept one already has the same stream of the
    /// same account.
    pub duplicates: usize,
    /// Links left on the trashed tile: their connector excludes one already feeding the kept
    /// tile (manifest `excludes`, as forges and calendars).
    pub skipped: usize,
    /// What was moved, to put it back (`POST /tiles/unmerge-links`).
    pub moves: Vec<Move>,
}

/// A link that moved from a tile to the kept one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Move {
    /// `connector_link`.
    pub table: String,
    /// The column that holds the tile.
    pub col: String,
    pub id: String,
    /// The tile it fed before.
    pub from: String,
}

/// The tables whose rows a move can touch, and the column that holds the tile.
fn column_of(table: &str) -> Option<&'static [&'static str]> {
    match table {
        "connector_link" => Some(&["tile_id"]),
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
pub struct Body {
    pub target: String,
    pub sources: Vec<String>,
}

impl Db {
    /// Puts links back where a merge took them from. A link that is not on the kept tile any
    /// more (moved again meanwhile) is left alone. Returns how many went back.
    pub async fn unmerge_tile_links(
        &self,
        user_id: &str,
        target: &str,
        moves: &[Move],
    ) -> Result<usize> {
        let mut back = 0;
        let mut tx = self.pool.begin().await?;
        // The tiles it goes back to must be the user's own (trashed ones included).
        for m in moves {
            let own = sqlx::query("SELECT id FROM tile WHERE user_id = $1 AND id = $2")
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
    pub async fn merge_tile_links(
        &self,
        user_id: &str,
        target: &str,
        sources: &[String],
    ) -> Result<MergedLinks> {
        let mut out = MergedLinks::default();
        let mut tx = self.pool.begin().await?;
        let rank = |c: &str| crate::manifest::all().iter().position(|m| m.id == c);
        // The links of a tile: (id, connector, what makes two links the same stream), best
        // connector first, so that between two that exclude each other the first one wins.
        const SQL: &str = "SELECT id, connector, CAST(account_id AS TEXT) || '\u{1f}' || \
                           CAST(settings AS TEXT) AS k FROM connector_link \
                           WHERE user_id = $1 AND tile_id = $2";
        let links = |rows: Vec<sqlx::any::AnyRow>| {
            let mut v: Vec<(String, String, String)> = rows
                .iter()
                .map(|r| {
                    (
                        r.get("id"),
                        r.get("connector"),
                        normal(&r.get::<String, _>("k")),
                    )
                })
                .collect();
            v.sort_by_key(|(_, c, _)| rank(c));
            v
        };
        let mut have = links(
            sqlx::query(SQL)
                .bind(user_id)
                .bind(target)
                .fetch_all(&mut *tx)
                .await?,
        );
        for src in sources.iter().filter(|s| s.as_str() != target) {
            let rows = sqlx::query(SQL)
                .bind(user_id)
                .bind(src)
                .fetch_all(&mut *tx)
                .await?;
            for (id, connector, k) in links(rows) {
                if have.iter().any(|(_, c, hk)| *c == connector && *hk == k) {
                    // Left where it is: it keeps feeding the trashed tile, nothing is lost
                    // and undoing the merge has nothing to put back.
                    out.duplicates += 1;
                    continue;
                }
                if have
                    .iter()
                    .any(|(_, c, _)| crate::manifest::exclusive(c, &connector))
                {
                    out.skipped += 1;
                    continue;
                }
                sqlx::query(
                    "UPDATE connector_link SET tile_id = $1 WHERE user_id = $2 AND id = $3",
                )
                .bind(target)
                .bind(user_id)
                .bind(&id)
                .execute(&mut *tx)
                .await?;
                out.moved += 1;
                out.moves.push(Move {
                    table: "connector_link".into(),
                    col: "tile_id".into(),
                    id: id.clone(),
                    from: src.clone(),
                });
                have.push((id, connector, k));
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

/// POST /api/v1/tiles/merge-links — `{ target, sources }`: the links of the merged tiles
/// feed the kept one from now on.
pub async fn merge(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<Body>,
) -> Result<Json<MergedLinks>, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.db.tile_exists(&uid, &b.target).await? {
        return Err(Coded::new("tile.unknown", "unknown tile (sync first)").into());
    }
    Ok(Json(
        state
            .db
            .merge_tile_links(&uid, &b.target, &b.sources)
            .await?,
    ))
}

#[derive(Debug, Deserialize)]
pub struct UnmergeBody {
    pub target: String,
    pub moves: Vec<Move>,
}

/// POST /api/v1/tiles/unmerge-links — `{ target, moves }`: puts back what a merge moved.
pub async fn unmerge(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<UnmergeBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let back = state
        .db
        .unmerge_tile_links(&uid, &b.target, &b.moves)
        .await?;
    Ok(Json(serde_json::json!({ "back": back })))
}
