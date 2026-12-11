//! HTTP routes for linked calendars (signed-in user only, never with an API token).

use super::{fetch, ics, select, sync_with, Feed, NewFeed, Source};
use crate::auth::{require_user, require_user_limited};
use crate::error::{bad, AppError, Coded};
use crate::forges::routes::Removal;
use crate::manifest::clean_settings;
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

/// GET /api/v1/calendars
pub async fn list(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(json!({ "calendars": state.db.feeds_of(&uid).await? })))
}

#[derive(Deserialize)]
pub struct AccountBody {
    server: String,
    username: String,
    password: String,
}

/// GET /api/v1/caldav-accounts
pub async fn accounts(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(
        json!({ "accounts": state.db.caldav_accounts(&uid).await? }),
    ))
}

/// POST /api/v1/caldav-accounts — keeps a CalDAV account once it answers, with its
/// calendars to pick one.
pub async fn add_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<AccountBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    let acc = fetch::Account {
        server: b.server.trim(),
        username: b.username.trim(),
        password: b.password.trim(),
    };
    let calendars = fetch::list(&state.http, &acc).await.map_err(|e| {
        tracing::warn!("CalDAV account not read: {e:#}");
        bad(e)
    })?;
    tracing::info!("CalDAV account: {} calendars", calendars.len());
    let sealed = state
        .secrets()
        .map_err(bad)?
        .seal(acc.password)
        .map_err(bad)?;
    let account = state
        .db
        .save_caldav_account(&uid, acc.server, acc.username, &sealed)
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "account": account, "calendars": calendars })),
    ))
}

/// GET /api/v1/caldav-accounts/{id}/calendars — the calendars of an account, to pick one.
pub async fn account_calendars(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    let a = state
        .db
        .caldav_account(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    let password = state.secrets().map_err(bad)?.open(&a.secret).map_err(bad)?;
    let acc = fetch::Account {
        server: &a.server,
        username: &a.username,
        password: &password,
    };
    let calendars = fetch::list(&state.http, &acc).await.map_err(bad)?;
    Ok(Json(json!({ "calendars": calendars })))
}

/// DELETE /api/v1/caldav-accounts/{id} — forgets it and unlinks its calendars. The events
/// already brought stay, unless `?entries=trash`.
pub async fn remove_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let feeds: Vec<String> = state
        .db
        .feeds_of(&uid)
        .await?
        .into_iter()
        .filter(|f| f.account_id.as_deref() == Some(id.as_str()))
        .map(|f| f.id)
        .collect();
    if !state.db.delete_caldav_account(&uid, &id).await? {
        return Err(AppError::NotFound);
    }
    for f in &feeds {
        state.engine.forget(super::ID, f);
    }
    let trashed = if q.trash() {
        state
            .trash_sourced(&uid, None, |s| {
                s.get("feed")
                    .and_then(Value::as_str)
                    .is_some_and(|f| feeds.iter().any(|x| x == f))
            })
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}

#[derive(Deserialize)]
pub struct PreviewBody {
    source: Source,
    /// What the calendar would bring (the `settings` of the manifest).
    #[serde(default)]
    settings: Value,
    /// Before `settings` (a cached older app).
    #[serde(default)]
    title_filter: Option<String>,
}

fn brief(e: &ics::CalEvent) -> Value {
    json!({
        "title": e.summary,
        "location": e.location,
        "start": super::iso(e.start),
        "end": e.end.map(super::iso),
        "all_day": e.all_day,
    })
}

/// POST /api/v1/calendars/preview — what linking would bring, before linking.
pub async fn preview(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<PreviewBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    let (name, events) = b.source.read(&state, &uid).await.map_err(bad)?;
    let settings = clean_settings(
        super::ID,
        &with_legacy(&b.settings, None, b.title_filter.as_ref()),
    )
    .map_err(AppError::BadRequest)?;
    let filter = settings.get("title_filter").and_then(Value::as_str);
    let mut events: Vec<_> = select(events, None, filter)
        .into_iter()
        .filter(|e| !e.cancelled)
        .collect();
    events.sort_by_key(|e| e.start);
    let now = Utc::now();
    let (past, upcoming): (Vec<_>, Vec<_>) = events.iter().partition(|e| e.start <= now);
    Ok(Json(json!({
        "name": name,
        "total": events.len(),
        "upcoming": upcoming.len(),
        "past": past.len(),
        "first_at": events.first().map(|e| super::iso(e.start)),
        "next": upcoming.iter().take(3).map(|e| brief(e)).collect::<Vec<_>>(),
        "last": past.iter().rev().take(3).map(|e| brief(e)).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
pub struct CreateBody {
    tracker_id: String,
    source: Source,
    #[serde(default)]
    name: Option<String>,
    /// What it brings (the `settings` of the manifest): past events, title filter…
    #[serde(default)]
    settings: Value,
    /// Before `settings` (a cached older app): taken when `settings` does not say.
    #[serde(default)]
    include_past: Option<bool>,
    #[serde(default)]
    title_filter: Option<String>,
}

/// `settings` of a request, with the two fields older apps sent at the top level.
fn with_legacy(settings: &Value, past: Option<bool>, filter: Option<&String>) -> Value {
    if !settings.is_object() && !settings.is_null() {
        return settings.clone(); // refused by the check
    }
    let mut o = settings.as_object().cloned().unwrap_or_default();
    if let Some(p) = past {
        o.entry("include_past").or_insert(Value::Bool(p));
    }
    if let Some(f) = filter {
        o.entry("title_filter").or_insert(Value::String(f.clone()));
    }
    Value::Object(o)
}

async fn synced(
    state: &AppState,
    uid: &str,
    feed: &Feed,
    reset: bool,
) -> Result<Json<Value>, AppError> {
    // Asked by hand: a calendar that kept failing is read again at once.
    state.engine.forget(super::ID, &feed.id);
    // A failed read is kept on the calendar (last_error) and shown by the app.
    let _ = sync_with(state, feed, reset).await;
    let fresh = state
        .db
        .feed(uid, &feed.id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "calendar": fresh })))
}

/// POST /api/v1/calendars — links a calendar to a tracker, and reads it right away.
pub async fn create(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<CreateBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.db.tracker_exists(&uid, &b.tracker_id).await? {
        return Err(Coded::new("tracker.unknown", "compteur inconnu (synchronise d'abord)").into());
    }
    if state.db.source_kind(&uid, &b.tracker_id).await? == Some("forge") {
        return Err(Coded::new(
            "tracker.follows_forge",
            "ce compteur suit déjà des commits : délie d'abord ses comptes",
        )
        .into());
    }
    // Checked now, so a typo shows up here rather than at the first read.
    match &b.source {
        Source::Link { url } => drop(fetch::check_url(url).map_err(bad)?),
        Source::Caldav {
            server, calendar, ..
        } => {
            fetch::check_url(server).map_err(bad)?;
            fetch::check_url(calendar).map_err(bad)?;
        }
        Source::Account { calendar, .. } => drop(fetch::check_url(calendar).map_err(bad)?),
    }
    // A password given here makes (or updates) an account of the general settings.
    let source = state
        .caldav_account_for(&uid, &b.source)
        .await
        .map_err(bad)?;
    let hint = source.resolve(&state, &uid).await.map_err(bad)?.hint();
    let name = b
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_else(|| "Calendrier".into());
    let settings = clean_settings(
        super::ID,
        &with_legacy(&b.settings, b.include_past, b.title_filter.as_ref()),
    )
    .map_err(AppError::BadRequest)?;
    let sealed = state.seal_source(&source).map_err(bad)?;
    let feed = state
        .db
        .insert_feed(
            &uid,
            &sealed,
            &NewFeed {
                tracker_id: &b.tracker_id,
                source: &source,
                hint: &hint,
                name: &name,
                settings: &settings,
            },
        )
        .await?;
    let res = synced(&state, &uid, &feed, false).await?;
    Ok((StatusCode::CREATED, res))
}

/// POST /api/v1/calendars/{id}/sync — reads it now.
pub async fn sync_now(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    let feed = state.db.feed(&uid, &id).await?.ok_or(AppError::NotFound)?;
    synced(&state, &uid, &feed, false).await
}

/// POST /api/v1/calendars/{id}/reimport — reads it again and rebuilds its entries: they are
/// put back as freshly read (the trashed ones come back, what the user changed in them is
/// lost) and the ones the calendar no longer has are erased for good.
pub async fn reimport(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    state.db.feed(&uid, &id).await?.ok_or(AppError::NotFound)?;
    // What this calendar brought and was erased for good is forgotten: it can come back.
    state.db.bump_feed_epoch(&uid, &id).await?;
    let feed = state.db.feed(&uid, &id).await?.ok_or(AppError::NotFound)?;
    synced(&state, &uid, &feed, true).await
}

/// PATCH /api/v1/calendars/{id} — its name and icon (no name: kept, no icon: the default).
pub async fn update(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(b): Json<crate::look::Look>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let (name, icon) = (b.name(), b.icon());
    if !state
        .db
        .set_feed_look(&uid, &id, name.as_deref(), icon.as_deref())
        .await?
    {
        return Err(AppError::NotFound);
    }
    let feed = state.db.feed(&uid, &id).await?.ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "calendar": feed })))
}

/// PATCH /api/v1/calendars/{id}/settings — what it brings: the fields of `settings` in the calendar
/// manifest (checked against it), then reads the calendar again so the change shows at once.
/// Events already brought stay unless the next read no longer selects them, as for any read.
pub async fn set_settings(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(b): Json<Value>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user_limited(&state, &jar, "caldav").await?;
    let settings = clean_settings(super::ID, &b).map_err(AppError::BadRequest)?;
    if !state.db.set_feed_settings(&uid, &id, &settings).await? {
        return Err(AppError::NotFound);
    }
    let feed = state.db.feed(&uid, &id).await?.ok_or(AppError::NotFound)?;
    synced(&state, &uid, &feed, false).await
}

/// DELETE /api/v1/calendars/{id} — unlinks it. The events already brought stay, unless
/// `?entries=trash`.
pub async fn remove(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.db.delete_feed(&uid, &id).await? {
        return Err(AppError::NotFound);
    }
    state.engine.forget(super::ID, &id);
    let trashed = if q.trash() {
        state
            .trash_sourced(&uid, None, |s| {
                s.get("feed").and_then(Value::as_str) == Some(id.as_str())
            })
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}
