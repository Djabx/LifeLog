//! HTTP routes of the outgoing webhooks (signed-in user only, never with an API token).

use super::{body, hook_of, iso, send, tile_info, Hook, EVENTS, FORMATS, HOOK_COLUMNS};
use crate::auth::{require_user, require_user_limited};
use crate::db::Row;
use crate::error::{bad, AppError};
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::{Duration, Offset, TimeZone, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

/// Webhooks a tile may have.
pub const MAX_PER_TILE: i64 = 10;

async fn hooks(state: &AppState, user_id: &str, id: Option<&str>) -> Result<Vec<Hook>, AppError> {
    let only = if id.is_some() { " AND h.id = $2" } else { "" };
    let sql = format!(
        "SELECT {HOOK_COLUMNS} FROM out_hook h WHERE h.user_id = $1{only} ORDER BY h.created_at, h.id"
    );
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
    if let Some(id) = id {
        q = q.bind(id);
    }
    Ok(q.fetch_all(&state.db.pool)
        .await?
        .iter()
        .map(hook_of)
        .collect())
}

async fn one(state: &AppState, user_id: &str, id: &str) -> Result<Hook, AppError> {
    hooks(state, user_id, Some(id))
        .await?
        .into_iter()
        .next()
        .ok_or(AppError::NotFound)
}

/// GET /api/v1/outhooks
pub async fn list(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(json!({ "hooks": hooks(&state, &uid, None).await? })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct HookBody {
    tile_id: Option<String>,
    name: Option<String>,
    url: Option<String>,
    format: Option<String>,
    events: Option<Vec<String>>,
    include_note: Option<bool>,
    lang: Option<String>,
    enabled: Option<bool>,
}

fn check_name(name: &str) -> Result<String, AppError> {
    let name: String = name.trim().chars().take(80).collect();
    if name.is_empty() {
        return Err(AppError::BadRequest("nom obligatoire".into()));
    }
    Ok(name)
}

fn check_format(f: &str) -> Result<(), AppError> {
    FORMATS
        .contains(&f)
        .then_some(())
        .ok_or_else(|| AppError::BadRequest("unknown format".into()))
}

fn check_events(events: &[String]) -> Result<String, AppError> {
    if events.is_empty() {
        return Err(AppError::BadRequest("choose at least one moment".into()));
    }
    if let Some(e) = events.iter().find(|e| !EVENTS.contains(&e.as_str())) {
        return Err(AppError::BadRequest(format!("unknown moment: {e}")));
    }
    let mut list: Vec<&str> = EVENTS
        .iter()
        .copied()
        .filter(|e| events.iter().any(|x| x == e))
        .collect();
    list.dedup();
    Ok(serde_json::to_string(&list).expect("JSON"))
}

fn check_lang(l: &str) -> &'static str {
    if l == "en" {
        "en"
    } else {
        "fr"
    }
}

/// A new signing secret, sealed for the database, and in clear to show once.
fn secret(state: &AppState) -> Result<(String, String), AppError> {
    let sb = state
        .secrets
        .as_ref()
        .ok_or_else(|| AppError::Internal("unreadable server key".into()))?;
    let plain = send::new_secret();
    let sealed = sb
        .seal(&plain)
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok((sealed, plain))
}

/// POST /api/v1/outhooks — returns the webhook, and its signing secret (JSON format) once.
pub async fn create(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<HookBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user(&state, &jar).await?;
    let tile_id = b
        .tile_id
        .ok_or_else(|| AppError::BadRequest("a tile is required".into()))?;
    if !state.db.tile_exists(&uid, &tile_id).await? {
        return Err(AppError::BadRequest("unknown tile (sync first)".into()));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT CAST(COUNT(*) AS BIGINT) FROM out_hook WHERE user_id = $1 AND tile_id = $2",
    )
    .bind(&uid)
    .bind(&tile_id)
    .fetch_one(&state.db.pool)
    .await?;
    if count >= MAX_PER_TILE {
        return Err(AppError::BadRequest(format!(
            "{MAX_PER_TILE} webhooks at most per tile"
        )));
    }
    let name = check_name(b.name.as_deref().unwrap_or("Webhook"))?;
    let url = send::check_target(&state, b.url.as_deref().unwrap_or_default())
        .await
        .map_err(bad)?;
    let format = b.format.unwrap_or_else(|| "json".into());
    check_format(&format)?;
    let events = check_events(&b.events.unwrap_or_else(|| vec!["event.created".into()]))?;
    let (sealed, plain) = if format == "json" {
        let (s, p) = secret(&state)?;
        (Some(s), Some(p))
    } else {
        (None, None)
    };
    let id = uuid::Uuid::now_v7().to_string();
    sqlx::query(
        "INSERT INTO out_hook (id, user_id, tile_id, name, url, format, events, include_note, lang, secret, enabled, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11)",
    )
    .bind(&id)
    .bind(&uid)
    .bind(&tile_id)
    .bind(&name)
    .bind(url.as_str())
    .bind(&format)
    .bind(&events)
    .bind(b.include_note.unwrap_or(false) as i64)
    .bind(check_lang(b.lang.as_deref().unwrap_or("fr")))
    .bind(sealed)
    .bind(iso(Utc::now()))
    .execute(&state.db.pool)
    .await?;
    let hook = one(&state, &uid, &id).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "hook": hook, "secret": plain })),
    ))
}

/// The kind of call an example shows: the one that carries the most.
const PREVIEW_ORDER: [&str; 5] = [
    "span.stopped",
    "event.created",
    "event.updated",
    "span.started",
    "event.deleted",
];

/// POST /api/v1/outhooks/preview — what a webhook with these settings would send, for a
/// made-up entry that fills every measure of the tile. Nothing is saved or called.
pub async fn preview(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<HookBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let format = b.format.unwrap_or_else(|| "json".into());
    check_format(&format)?;
    let events = b.events.unwrap_or_else(|| vec!["event.created".into()]);
    check_events(&events)?;
    let kind = PREVIEW_ORDER
        .into_iter()
        .find(|k| events.iter().any(|e| e == k))
        .expect("checked above");
    let tile_id = b
        .tile_id
        .ok_or_else(|| AppError::BadRequest("a tile is required".into()))?;
    let mut conn = state.db.pool.acquire().await?;
    let tile = tile_info(&mut conn, &uid, &tile_id)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
        .ok_or_else(|| AppError::BadRequest("unknown tile (sync first)".into()))?;
    let now = Utc::now();
    let measures: serde_json::Map<String, Value> = tile
        .fields
        .iter()
        // A star rating goes up to 5.
        .map(|(id, _, unit)| {
            let v = if unit.as_deref() == Some("★") {
                4
            } else {
                10
            };
            (id.clone(), json!(v))
        })
        .collect();
    let offset = state
        .config
        .timezone
        .offset_from_utc_datetime(&now.naive_utc())
        .fix()
        .local_minus_utc()
        / 60;
    let mut row = Row::new();
    row.insert("id".into(), json!(uuid::Uuid::now_v7().to_string()));
    let start = if tile.span {
        now - Duration::hours(1)
    } else {
        now
    };
    row.insert("occurred_at".into(), json!(iso(start)));
    if tile.span && kind != "span.started" {
        row.insert("ended_at".into(), json!(iso(now)));
    }
    row.insert("tz_offset".into(), json!(offset));
    row.insert("measures".into(), json!(json!(measures).to_string()));
    row.insert("note".into(), json!("…"));
    let call = body(kind, &tile, &row, b.include_note.unwrap_or(false), now);
    let lang = check_lang(b.lang.as_deref().unwrap_or("fr"));
    Ok(Json(
        json!({ "preview": send::preview(&format, lang, &call) }),
    ))
}

/// PATCH /api/v1/outhooks/{id} — changes what is given. Switching to the JSON format
/// creates a signing secret, returned once.
pub async fn update(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(b): Json<HookBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let before = one(&state, &uid, &id).await?;
    let has_secret: bool =
        sqlx::query_scalar::<_, Option<String>>("SELECT secret FROM out_hook WHERE id = $1")
            .bind(&id)
            .fetch_one(&state.db.pool)
            .await?
            .is_some();
    let name = match &b.name {
        Some(n) => check_name(n)?,
        None => before.name,
    };
    let url = match &b.url {
        Some(u) => send::check_target(&state, u)
            .await
            .map_err(bad)?
            .to_string(),
        None => before.url,
    };
    let format = b.format.clone().unwrap_or(before.format);
    check_format(&format)?;
    let events = match &b.events {
        Some(e) => check_events(e)?,
        None => serde_json::to_string(&before.events).expect("JSON"),
    };
    let mut plain = None;
    if format == "json" && !has_secret {
        let (sealed, p) = secret(&state)?;
        sqlx::query("UPDATE out_hook SET secret = $1 WHERE id = $2")
            .bind(sealed)
            .bind(&id)
            .execute(&state.db.pool)
            .await?;
        plain = Some(p);
    }
    let enabled = b.enabled.unwrap_or(before.enabled);
    sqlx::query(
        "UPDATE out_hook SET name = $1, url = $2, format = $3, events = $4, include_note = $5, lang = $6, enabled = $7 WHERE id = $8 AND user_id = $9",
    )
    .bind(&name)
    .bind(&url)
    .bind(&format)
    .bind(&events)
    .bind(b.include_note.unwrap_or(before.include_note) as i64)
    .bind(check_lang(b.lang.as_deref().unwrap_or(&before.lang)))
    .bind(enabled as i64)
    .bind(&id)
    .bind(&uid)
    .execute(&state.db.pool)
    .await?;
    if enabled && !before.enabled {
        // Back on: it starts afresh.
        sqlx::query("UPDATE out_hook SET failing_since = NULL WHERE id = $1")
            .bind(&id)
            .execute(&state.db.pool)
            .await?;
    }
    if !enabled {
        // Paused: what was waiting is dropped, not sent later.
        sqlx::query("DELETE FROM out_delivery WHERE hook_id = $1 AND at IS NULL")
            .bind(&id)
            .execute(&state.db.pool)
            .await?;
    }
    Ok(Json(
        json!({ "hook": one(&state, &uid, &id).await?, "secret": plain }),
    ))
}

/// DELETE /api/v1/outhooks/{id} — the webhook and its history.
pub async fn remove(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let uid = require_user(&state, &jar).await?;
    one(&state, &uid, &id).await?;
    sqlx::query("DELETE FROM out_delivery WHERE hook_id = $1")
        .bind(&id)
        .execute(&state.db.pool)
        .await?;
    sqlx::query("DELETE FROM out_hook WHERE id = $1 AND user_id = $2")
        .bind(&id)
        .bind(&uid)
        .execute(&state.db.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/v1/outhooks/{id}/test — calls the address now with a sample.
pub async fn test(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<send::Delivery>, AppError> {
    let uid = require_user_limited(&state, &jar, "outhook-test").await?;
    let d = send::test(&state, &uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(d))
}

/// GET /api/v1/outhooks/{id}/deliveries — the latest attempts.
pub async fn deliveries(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    one(&state, &uid, &id).await?;
    Ok(Json(
        json!({ "deliveries": send::history(&state, &id, 20).await? }),
    ))
}
