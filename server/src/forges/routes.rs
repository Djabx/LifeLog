//! HTTP routes for linked forge accounts (signed-in user only, never with an API token).

use super::remote::{self, clean_emails, Kind, Remote};
use super::{running, sync, Account, NewAccount};
use crate::auth::require_user;
use crate::error::AppError;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::DateTime;
use serde::Deserialize;
use serde_json::{json, Value};

fn bad(e: anyhow::Error) -> AppError {
    AppError::BadRequest(format!("{e:#}"))
}

/// What the app shows of an account: the row, and whether it is being read.
fn view(state: &AppState, a: &Account) -> Value {
    let mut v = json!(a);
    v["syncing"] = json!(running(state, &a.id));
    v
}

/// GET /api/v1/forges
pub async fn list(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let all: Vec<Value> = state
        .db
        .forges_of(&uid)
        .await?
        .iter()
        .map(|a| view(&state, a))
        .collect();
    Ok(Json(json!({ "forges": all })))
}

#[derive(Deserialize)]
pub struct CheckBody {
    kind: String,
    #[serde(default)]
    url: String,
    token: String,
}

fn kind_of(s: &str) -> Result<Kind, AppError> {
    Kind::parse(s).ok_or_else(|| AppError::BadRequest("forge inconnue".into()))
}

/// Checks a token: who it belongs to, their addresses, and how many repositories it sees.
async fn ask(
    state: &AppState,
    b: &CheckBody,
) -> Result<(Kind, String, remote::Me, usize), AppError> {
    let kind = kind_of(&b.kind)?;
    let token = b.token.trim();
    if token.is_empty() {
        return Err(AppError::BadRequest("jeton manquant".into()));
    }
    let base = remote::instance(kind, &b.url).map_err(bad)?;
    let r = Remote {
        http: &state.http,
        kind,
        api: remote::api_root(kind, &base).map_err(bad)?,
        token,
    };
    let me = r.me().await.map_err(bad)?;
    let repos = r.repos(None).await.map_err(bad)?;
    Ok((
        kind,
        base.as_str().trim_end_matches('/').to_string(),
        me,
        repos.len(),
    ))
}

/// POST /api/v1/forges/check — who the token belongs to, before linking.
pub async fn check(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<CheckBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.rate_limit.check(&format!("forge:{uid}")) {
        return Err(AppError::TooManyRequests);
    }
    let (_, url, me, repos) = ask(&state, &b).await?;
    Ok(Json(
        json!({ "url": url, "login": me.login, "emails": me.emails, "repos": repos }),
    ))
}

#[derive(Deserialize)]
pub struct CreateBody {
    tracker_id: String,
    #[serde(flatten)]
    forge: CheckBody,
    /// Author addresses that count; the account's own when empty.
    #[serde(default)]
    emails: Vec<String>,
    /// Where the history starts (RFC 3339); all of it when missing.
    #[serde(default)]
    since: Option<String>,
}

fn checked_since(since: Option<&str>) -> Result<Option<String>, AppError> {
    match since.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) => DateTime::parse_from_rfc3339(s)
            .map(|t| Some(t.to_utc().to_rfc3339()))
            .map_err(|_| AppError::BadRequest("date de début invalide".into())),
    }
}

/// Reads an account in the background: a first reading can take a few minutes.
fn spawn_sync(state: &AppState, a: Account) {
    let state = state.clone();
    tokio::spawn(async move {
        let _ = sync(&state, &a).await;
    });
}

/// POST /api/v1/forges — links an account to a tracker, and starts reading it.
pub async fn create(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<CreateBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.rate_limit.check(&format!("forge:{uid}")) {
        return Err(AppError::TooManyRequests);
    }
    if !state.db.tracker_exists(&uid, &b.tracker_id).await? {
        return Err(AppError::BadRequest(
            "compteur inconnu (synchronise d'abord)".into(),
        ));
    }
    if state.db.source_kind(&uid, &b.tracker_id).await? == Some("calendar") {
        return Err(AppError::BadRequest(
            "ce compteur suit déjà un calendrier : délie-le d'abord".into(),
        ));
    }
    let since = checked_since(b.since.as_deref())?;
    let (kind, url, me, _) = ask(&state, &b.forge).await?;
    let mut emails = clean_emails(b.emails);
    if emails.is_empty() {
        emails = me.emails;
    }
    if emails.is_empty() {
        return Err(AppError::BadRequest(
            "aucune adresse e-mail : indique celles de tes commits".into(),
        ));
    }
    let sealed = state
        .secrets()
        .and_then(|s| s.seal(b.forge.token.trim()))
        .map_err(bad)?;
    let acc = state
        .db
        .insert_forge(
            &uid,
            &sealed,
            &NewAccount {
                tracker_id: &b.tracker_id,
                kind,
                base_url: &url,
                login: &me.login,
                emails: &emails,
                since: since.as_deref(),
            },
        )
        .await?;
    spawn_sync(&state, acc.clone());
    let mut v = view(&state, &acc);
    v["syncing"] = json!(true);
    Ok((StatusCode::CREATED, Json(json!({ "forge": v }))))
}

#[derive(Deserialize)]
pub struct UpdateBody {
    emails: Vec<String>,
}

/// PATCH /api/v1/forges/{id} — changes the addresses that count, and reads again.
pub async fn update(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(b): Json<UpdateBody>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let emails = clean_emails(b.emails);
    if emails.is_empty() {
        return Err(AppError::BadRequest("indique au moins une adresse".into()));
    }
    if !state.db.set_forge_emails(&uid, &id, &emails).await? {
        return Err(AppError::NotFound);
    }
    let acc = state.db.forge(&uid, &id).await?.ok_or(AppError::NotFound)?;
    spawn_sync(&state, acc.clone());
    let mut v = view(&state, &acc);
    v["syncing"] = json!(true);
    Ok(Json(json!({ "forge": v })))
}

/// POST /api/v1/forges/{id}/sync — reads it now, in the background.
pub async fn sync_now(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user(&state, &jar).await?;
    if !state.rate_limit.check(&format!("forge:{uid}")) {
        return Err(AppError::TooManyRequests);
    }
    let acc = state.db.forge(&uid, &id).await?.ok_or(AppError::NotFound)?;
    spawn_sync(&state, acc.clone());
    let mut v = view(&state, &acc);
    v["syncing"] = json!(true);
    Ok((StatusCode::ACCEPTED, Json(json!({ "forge": v }))))
}

/// DELETE /api/v1/forges/{id} — unlinks it, and forgets its token. The entries stay.
pub async fn remove(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let uid = require_user(&state, &jar).await?;
    if state.db.delete_forge(&uid, &id).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}
