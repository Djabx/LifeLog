//! HTTP routes for the Lichess account (signed-in user only).

use super::{running, sync, Account, NewAccount, DEFAULT_URL};
use crate::auth::{require_user, require_user_limited};
use crate::error::{bad, AppError, Coded};
use crate::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use serde::Deserialize;
use serde_json::{json, Value};

fn view(state: &AppState, a: &Account, syncing: bool) -> Value {
    let mut v = json!(a);
    v["has_token"] = json!(!a.secret.is_empty());
    v["syncing"] = json!(syncing || running(state, &a.id));
    v
}

/// GET /api/v1/lichess — the account, or null. The token never leaves the server.
pub async fn get(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    let acc = state.db.lichess_account(&uid).await?;
    Ok(Json(
        json!({ "account": acc.map(|a| view(&state, &a, false)) }),
    ))
}

#[derive(Deserialize)]
pub struct Body {
    username: String,
    /// A new token; absent or empty keeps the one there is.
    #[serde(default)]
    token: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    games_tracker: Option<String>,
    #[serde(default)]
    puzzles_tracker: Option<String>,
    #[serde(default)]
    lang: String,
}

fn valid_name(n: &str) -> bool {
    (2..=30).contains(&n.len())
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// PUT /api/v1/lichess — sets the account and where games and puzzles go, then reads it.
pub async fn put(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(b): Json<Body>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "lichess").await?;
    let username = b.username.trim();
    if !valid_name(username) {
        return Err(
            Coded::new("lichess.invalid_name", "nom d'utilisateur Lichess invalide").into(),
        );
    }
    let base = if b.url.trim().is_empty() {
        DEFAULT_URL.to_string()
    } else {
        crate::calendar::fetch::check_url(&b.url)
            .map_err(bad)?
            .as_str()
            .trim_end_matches('/')
            .to_string()
    };
    let old = state.db.lichess_account(&uid).await?;
    let token = b.token.trim();
    let has_token = !token.is_empty() || old.as_ref().is_some_and(|a| !a.secret.is_empty());
    let games = b.games_tracker.filter(|t| !t.is_empty());
    let puzzles = b.puzzles_tracker.filter(|t| !t.is_empty());
    if puzzles.is_some() && !has_token {
        return Err(Coded::new(
            "lichess.puzzles_need_token",
            "les problèmes demandent un jeton",
        )
        .into());
    }
    if games.is_none() && puzzles.is_none() {
        return Err(Coded::new(
            "lichess.no_tracker",
            "choisis un compteur pour les parties ou les problèmes",
        )
        .into());
    }
    for t in games.iter().chain(puzzles.iter()) {
        if !state.db.tracker_exists(&uid, t).await? {
            return Err(
                Coded::new("tracker.unknown", "compteur inconnu (synchronise d'abord)").into(),
            );
        }
    }
    let sealed = if token.is_empty() {
        None
    } else {
        Some(state.secrets().and_then(|s| s.seal(token)).map_err(bad)?)
    };
    let acc = state
        .db
        .save_lichess_account(
            &uid,
            &NewAccount {
                username,
                base_url: &base,
                sealed: sealed.as_deref(),
                games_tracker: games.as_deref(),
                puzzles_tracker: puzzles.as_deref(),
                lang: if b.lang.starts_with("fr") { "fr" } else { "en" },
            },
        )
        .await?;
    spawn(&state, &acc);
    Ok((
        StatusCode::OK,
        Json(json!({ "account": view(&state, &acc, true) })),
    ))
}

fn spawn(state: &AppState, acc: &Account) {
    let task = (state.clone(), acc.clone());
    tokio::spawn(async move {
        let _ = sync(&task.0, &task.1).await;
    });
}

/// POST /api/v1/lichess/sync — reads it now, in the background.
pub async fn sync_now(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "lichess").await?;
    let acc = state
        .db
        .lichess_account(&uid)
        .await?
        .ok_or(AppError::NotFound)?;
    // A reading asked for starts the waits after failures over.
    state.engine.forget(super::ID, &acc.id);
    spawn(&state, &acc);
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "account": view(&state, &acc, true) })),
    ))
}

/// DELETE /api/v1/lichess — forgets the account and its token; the entries stay.
pub async fn remove(State(state): State<AppState>, jar: CookieJar) -> Result<StatusCode, AppError> {
    let uid = require_user(&state, &jar).await?;
    let id = state.db.lichess_account(&uid).await?.map(|a| a.id);
    if state.db.delete_lichess_account(&uid).await? {
        if let Some(id) = id {
            state.engine.forget(super::ID, &id);
        }
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(AppError::NotFound)
    }
}
