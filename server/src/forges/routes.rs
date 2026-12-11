//! HTTP routes for forge accounts and their links to trackers (signed-in user only, never
//! with an API token).

use super::remote::{self, clean_emails, Kind, Remote};
use super::{running, sync_with, Link, NewAccount};
use crate::auth::{require_user, require_user_limited};
use crate::error::{bad, AppError, Coded};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::DateTime;
use serde::Deserialize;
use serde_json::{json, Value};

// ---------- accounts (general settings) ----------

#[derive(Deserialize)]
pub struct TokenBody {
    kind: String,
    #[serde(default)]
    url: String,
    token: String,
}

/// Checks a token: who it belongs to, their addresses, and how many repositories it sees.
async fn ask(
    state: &AppState,
    b: &TokenBody,
) -> Result<(Kind, String, remote::Me, usize), AppError> {
    let kind = Kind::parse(&b.kind)
        .ok_or_else(|| AppError::from(Coded::new("forge.unknown_kind", "forge inconnue")))?;
    let token = b.token.trim();
    if token.is_empty() {
        return Err(Coded::new("forge.token_missing", "jeton manquant").into());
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

/// GET /api/v1/forge-accounts
pub async fn accounts(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(
        json!({ "accounts": state.db.forge_accounts_of(&uid).await? }),
    ))
}

/// POST /api/v1/forge-accounts — checks the token and keeps the account (the same forge
/// and login again only gets the new token).
pub async fn add_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<TokenBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "forge").await?;
    let (kind, url, me, repos) = ask(&state, &b).await?;
    let sealed = state
        .secrets()
        .and_then(|s| s.seal(b.token.trim()))
        .map_err(bad)?;
    let acc = state
        .db
        .save_forge_account(
            &uid,
            &sealed,
            &NewAccount {
                kind,
                base_url: &url,
                login: &me.login,
                emails: &me.emails,
            },
        )
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "account": acc, "repos": repos })),
    ))
}

/// What a removal asks: `?entries=trash` also moves to the trash what came from it,
/// otherwise the entries stay.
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

/// PATCH /api/v1/forge-accounts/{id} — its name and icon (empty: the default ones).
pub async fn update_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(b): Json<crate::look::Look>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let (name, icon) = (b.name(), b.icon());
    if !state
        .db
        .set_forge_account_look(&uid, &id, name.as_deref(), icon.as_deref())
        .await?
    {
        return Err(AppError::NotFound);
    }
    let account = state
        .db
        .forge_account(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "account": account })))
}

/// DELETE /api/v1/forge-accounts/{id} — forgets the token and unlinks every tracker.
/// The entries stay, unless `?entries=trash`.
pub async fn remove_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let links: Vec<String> = state
        .db
        .forge_links_of(&uid)
        .await?
        .into_iter()
        .filter(|l| l.account_id == id)
        .map(|l| l.id)
        .collect();
    if !state.db.delete_forge_account(&uid, &id).await? {
        return Err(AppError::NotFound);
    }
    for l in &links {
        state.engine.forget(super::ID, l);
    }
    let trashed = if q.trash() {
        state
            .trash_sourced(&uid, None, |s| {
                s.get("forge").and_then(Value::as_str) == Some(id.as_str())
            })
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}

// ---------- links (tracker settings) ----------

/// What the app shows of a link: the row, and whether it is being read.
fn view(state: &AppState, l: &Link) -> Value {
    let mut v = json!(l);
    v["syncing"] = json!(running(state, &l.id));
    v
}

/// Reads a link in the background: a first reading can take a few minutes.
/// With `reset`, the whole history is read again and the account's entries rebuilt.
fn spawn_sync(state: &AppState, l: &Link, reset: bool) -> Value {
    // Asked by hand: a link that kept failing is read again at once.
    state.engine.forget(super::ID, &l.id);
    let task = (state.clone(), l.clone());
    tokio::spawn(async move {
        let _ = sync_with(&task.0, &task.1, reset).await;
    });
    let mut v = view(state, l);
    v["syncing"] = json!(true);
    v
}

/// GET /api/v1/forges
pub async fn list(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let all: Vec<Value> = state
        .db
        .forge_links_of(&uid)
        .await?
        .iter()
        .map(|l| view(&state, l))
        .collect();
    Ok(Json(json!({ "forges": all })))
}

#[derive(Deserialize)]
pub struct CreateBody {
    tracker_id: String,
    account_id: String,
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
            .map_err(|_| {
                AppError::from(Coded::new("forge.since_invalid", "date de début invalide"))
            }),
    }
}

/// POST /api/v1/forges — links an account to a tracker, and starts reading it.
pub async fn create(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<CreateBody>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "forge").await?;
    if !state.db.tracker_exists(&uid, &b.tracker_id).await? {
        return Err(Coded::new("tracker.unknown", "compteur inconnu (synchronise d'abord)").into());
    }
    if state.db.source_kind(&uid, &b.tracker_id).await? == Some("calendar") {
        return Err(Coded::new(
            "tracker.follows_calendar",
            "ce compteur suit déjà un calendrier : délie-le d'abord",
        )
        .into());
    }
    let since = checked_since(b.since.as_deref())?;
    let acc = state
        .db
        .forge_account(&uid, &b.account_id)
        .await?
        .ok_or_else(|| {
            AppError::from(Coded::new(
                "forge.account_unknown",
                "compte de forge inconnu",
            ))
        })?;
    let mut emails = clean_emails(b.emails);
    if emails.is_empty() {
        emails = acc.emails;
    }
    if emails.is_empty() {
        return Err(Coded::new(
            "forge.emails_missing",
            "aucune adresse e-mail : indique celles de tes commits",
        )
        .into());
    }
    let link = state
        .db
        .insert_forge_link(&uid, &b.tracker_id, &acc.id, &emails, since.as_deref())
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "forge": spawn_sync(&state, &link, false) })),
    ))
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
        return Err(Coded::new("forge.emails_missing", "indique au moins une adresse").into());
    }
    if !state.db.set_forge_link_emails(&uid, &id, &emails).await? {
        return Err(AppError::NotFound);
    }
    let link = state
        .db
        .forge_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "forge": spawn_sync(&state, &link, false) })))
}

/// POST /api/v1/forges/{id}/sync — reads it now, in the background.
pub async fn sync_now(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "forge").await?;
    let link = state
        .db
        .forge_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "forge": spawn_sync(&state, &link, false) })),
    ))
}

/// POST /api/v1/forges/{id}/reimport — reads the whole history again, in the background:
/// the entries of the account in this tracker are put back as freshly imported (what the
/// user changed in them is lost, the trashed ones come back) and the ones that no longer
/// match are erased for good. What was typed by hand stays.
pub async fn reimport(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "forge").await?;
    let link = state
        .db
        .forge_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    if running(&state, &link.id) {
        return Err(Coded::new("connector.busy", "une lecture est déjà en cours").into());
    }
    // What this account brought and was erased for good is forgotten: it can come back.
    state.db.bump_forge_epoch(&uid, &link.id).await?;
    let link = state
        .db
        .forge_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "forge": spawn_sync(&state, &link, true) })),
    ))
}

/// DELETE /api/v1/forges/{id} — unlinks the account from the tracker. The entries stay,
/// unless `?entries=trash`: then the ones this account brought to the tracker go to the trash.
pub async fn remove(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let link = state
        .db
        .forge_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    state.db.delete_forge_link(&uid, &id).await?;
    state.engine.forget(super::ID, &id);
    let trashed = if q.trash() {
        state
            .trash_sourced(&uid, Some(&link.tracker_id), |s| {
                s.get("forge").and_then(Value::as_str) == Some(link.account_id.as_str())
            })
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}
