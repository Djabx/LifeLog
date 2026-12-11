//! How often a user wants each kind of source read.
//!
//! A connector reads its accounts every few minutes (its manifest). A user can ask for fewer
//! readings (every 3 hours, say): the loop then skips an account read more recently than that.

use crate::auth::require_user;
use crate::db::Db;
use crate::error::AppError;
use crate::AppState;
use anyhow::Result;
use axum::extract::{Path, State};
use axum::Json;
use axum_extra::extract::CookieJar;
use serde_json::{json, Value};
use sqlx::Row as _;

/// The shortest and longest wait that can be chosen, in minutes.
pub const MIN: i64 = 30;
pub const MAX: i64 = 24 * 60;

/// The kinds of source a schedule can be set for: the connectors with accounts, and the three that predate them.
pub fn kinds() -> Vec<&'static str> {
    let mut all: Vec<&'static str> = crate::accounts::CONNECTORS.to_vec();
    all.extend(["forge", "calendar", "lichess"]);
    all
}

impl Db {
    /// The user an account (a row of `table`) belongs to.
    pub async fn owner_of(&self, table: &str, id: &str) -> Result<Option<String>> {
        Ok(sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT user_id FROM {table} WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .map(|r| r.get::<String, _>("user_id")))
    }

    /// How often the user wants this kind of source read, in minutes.
    pub async fn read_every(&self, user_id: &str, kind: &str) -> Result<Option<i64>> {
        Ok(sqlx::query(
            "SELECT CAST(every_min AS BIGINT) AS every_min FROM source_schedule WHERE user_id = $1 AND kind = $2",
        )
        .bind(user_id)
        .bind(kind)
        .fetch_optional(&self.pool)
        .await?
        .map(|r| r.get::<i64, _>("every_min")))
    }

    /// Every schedule of a user.
    pub async fn read_everys(&self, user_id: &str) -> Result<Vec<(String, i64)>> {
        Ok(sqlx::query(
            "SELECT kind, CAST(every_min AS BIGINT) AS every_min FROM source_schedule WHERE user_id = $1 ORDER BY kind",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|r| (r.get::<String, _>("kind"), r.get::<i64, _>("every_min")))
        .collect())
    }

    /// Sets how often a kind of source is read (`None`: back to the connector's own interval).
    pub async fn set_read_every(
        &self,
        user_id: &str,
        kind: &str,
        every: Option<i64>,
    ) -> Result<()> {
        sqlx::query("DELETE FROM source_schedule WHERE user_id = $1 AND kind = $2")
            .bind(user_id)
            .bind(kind)
            .execute(&self.pool)
            .await?;
        if let Some(min) = every {
            sqlx::query(
                "INSERT INTO source_schedule (user_id, kind, every_min) VALUES ($1, $2, $3)",
            )
            .bind(user_id)
            .bind(kind)
            .bind(min)
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }
}

/// GET /api/v1/schedules — `{ schedules: [{ kind, every_min }] }`.
pub async fn list(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let all: Vec<Value> = state
        .db
        .read_everys(&uid)
        .await?
        .into_iter()
        .map(|(kind, every_min)| json!({ "kind": kind, "every_min": every_min }))
        .collect();
    Ok(Json(json!({ "schedules": all })))
}

/// PUT /api/v1/schedules/{kind} — `{ every_min }`, `null` to go back to the default.
pub async fn set(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(kind): Path<String>,
    Json(b): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !kinds().contains(&kind.as_str()) {
        return Err(AppError::NotFound);
    }
    let every = match b.get("every_min") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_i64() {
            Some(n) if (MIN..=MAX).contains(&n) => Some(n),
            _ => {
                return Err(AppError::BadRequest(format!(
                    "every_min must be between {MIN} and {MAX}"
                )))
            }
        },
    };
    state.db.set_read_every(&uid, &kind, every).await?;
    Ok(Json(json!({ "kind": kind, "every_min": every })))
}
