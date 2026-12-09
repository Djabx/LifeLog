//! Contents of the files attached to entries: one file per distinct content and user, named by
//! its SHA-256, under the attachments directory. The rows (what a file is, where it belongs)
//! travel through the sync like any other row; the bytes go through `/blobs/{sha256}`.

use crate::auth::require_user;
use crate::config::MAX_FILE;
use crate::db::{is_sha256, now, Db};
use crate::error::AppError;
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path, Request, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use axum_extra::extract::CookieJar;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row as _;
use std::path::PathBuf;
use tower::ServiceExt;
use tower_http::services::ServeFile;

impl Db {
    /// Bytes the user stores.
    pub async fn blobs_used(&self, user_id: &str) -> anyhow::Result<u64> {
        let r = sqlx::query(
            "SELECT CAST(COALESCE(SUM(size), 0) AS BIGINT) AS n FROM blob WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(r.get::<i64, _>("n") as u64)
    }

    pub async fn blob_size(&self, user_id: &str, sha: &str) -> anyhow::Result<Option<i64>> {
        Ok(
            sqlx::query("SELECT size FROM blob WHERE user_id = $1 AND sha256 = $2")
                .bind(user_id)
                .bind(sha)
                .fetch_optional(&self.pool)
                .await?
                .map(|r| r.get::<i64, _>("size")),
        )
    }

    pub async fn blob_add(&self, user_id: &str, sha: &str, size: i64) -> anyhow::Result<()> {
        sqlx::query("INSERT INTO blob (user_id, sha256, size, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, sha256) DO NOTHING")
            .bind(user_id)
            .bind(sha)
            .bind(size)
            .bind(now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Forgets the contents no attachment of the user refers to, and returns their names.
    pub async fn blobs_unused(&self, user_id: &str) -> anyhow::Result<Vec<String>> {
        let rows = sqlx::query("SELECT sha256 FROM blob WHERE user_id = $1 AND sha256 NOT IN (SELECT sha256 FROM attachment WHERE user_id = $1)")
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
        let names: Vec<String> = rows.iter().map(|r| r.get::<String, _>("sha256")).collect();
        for n in &names {
            sqlx::query("DELETE FROM blob WHERE user_id = $1 AND sha256 = $2")
                .bind(user_id)
                .bind(n)
                .execute(&self.pool)
                .await?;
        }
        Ok(names)
    }
}

fn path_of(state: &AppState, user_id: &str, sha: &str) -> PathBuf {
    state.config.attachments_dir.join(user_id).join(sha)
}

/// Removes from disk the contents nothing refers to any more (after erasures).
pub async fn sweep(state: &AppState, user_id: &str) -> anyhow::Result<()> {
    for sha in state.db.blobs_unused(user_id).await? {
        let _ = tokio::fs::remove_file(path_of(state, user_id, &sha)).await;
    }
    Ok(())
}

/// What the user stores and may store (0 = unlimited).
pub async fn usage(State(state): State<AppState>, jar: CookieJar) -> Result<Json<Value>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(json!({
        "used": state.db.blobs_used(&uid).await?,
        "max": state.config.attachments_max_per_user,
        "max_file": MAX_FILE,
    })))
}

/// Stores a content. Idempotent; the body must hash to the name in the URL.
pub async fn put(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(sha): Path<String>,
    body: Bytes,
) -> Result<StatusCode, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !is_sha256(&sha) {
        return Err(AppError::BadRequest("empreinte invalide".into()));
    }
    if body.len() as u64 > MAX_FILE {
        return Err(AppError::TooLarge(MAX_FILE));
    }
    if Sha256::digest(&body)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
        != sha
    {
        return Err(AppError::BadRequest(
            "le contenu ne correspond pas à l'empreinte".into(),
        ));
    }
    Ok(if store(&state, &uid, &sha, &body).await? {
        StatusCode::CREATED
    } else {
        StatusCode::NO_CONTENT
    })
}

/// Keeps a content for a user (already checked against its hash and the per-file limit). Gives
/// `false` when it was already there, `QuotaFull` when it would not fit.
pub async fn store(state: &AppState, uid: &str, sha: &str, body: &[u8]) -> Result<bool, AppError> {
    if state.db.blob_size(uid, sha).await?.is_some() {
        return Ok(false);
    }
    let max = state.config.attachments_max_per_user;
    if max > 0 && state.db.blobs_used(uid).await? + body.len() as u64 > max {
        return Err(AppError::QuotaFull);
    }
    let path = path_of(state, uid, sha);
    let dir = path
        .parent()
        .ok_or_else(|| AppError::Internal("chemin".into()))?;
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // Written aside then renamed: a crash never leaves half a file under its final name.
    let tmp = dir.join(format!(".{sha}.{}", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, body)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::fs::rename(&tmp, &path)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    state.db.blob_add(uid, sha, body.len() as i64).await?;
    Ok(true)
}

/// Serves a content (with `Range`, for large traces and videos to come).
pub async fn get(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(sha): Path<String>,
    req: Request,
) -> Result<Response, AppError> {
    let uid = require_user(&state, &jar).await?;
    if !is_sha256(&sha) || state.db.blob_size(&uid, &sha).await?.is_none() {
        return Err(AppError::NotFound);
    }
    // Serving a file cannot fail (`Infallible`): a missing file is a 404 response.
    let Ok(served) = ServeFile::new(path_of(&state, &uid, &sha))
        .oneshot(req)
        .await;
    let mut res = served.into_response();
    if res.status() == StatusCode::NOT_FOUND {
        return Err(AppError::NotFound);
    }
    // Whatever the file is, it is shown by the app, never run by the browser from here.
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
    Ok(res)
}
