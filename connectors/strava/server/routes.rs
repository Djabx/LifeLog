//! HTTP routes of the Strava export import (signed-in user only).

use super::{open_export, run, summarize, Job, Progress, RunRequest};
use crate::auth::{require_user, require_user_limited};
use crate::error::AppError;
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use serde_json::{json, Value};

/// POST /api/v1/import/strava — the zip as the body. Answers with what it holds.
pub async fn upload(
    State(state): State<AppState>,
    jar: CookieJar,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "strava").await?;
    // One waiting export per person: the previous one goes.
    state.imports.of::<Job>().drop_waiting(&uid);
    let dir = crate::imports::dir(&state);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = dir.join(format!("{id}.zip"));
    tokio::fs::write(&path, &body)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let p = path.clone();
    let acts = tokio::task::spawn_blocking(move || open_export(&p))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let acts = match acts {
        Ok(a) => a,
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            return Err(AppError::BadRequest(e.to_string()));
        }
    };
    let summary = summarize(&acts);
    let progress = Progress {
        state: "analyzed".into(),
        total: acts.len(),
        ..Default::default()
    };
    state.imports.of::<Job>().insert(
        &id,
        Job {
            user_id: uid,
            path,
            activities: acts,
            progress,
        },
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "summary": summary })),
    ))
}

/// POST /api/v1/import/strava/{id}/run — starts the import; it goes on in the background.
pub async fn start(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    Json(req): Json<RunRequest>,
) -> Result<StatusCode, AppError> {
    let uid = require_user(&state, &jar).await?;
    let job = state.imports.of::<Job>().start(&uid, &id)?;
    tokio::spawn(run(state, job, req));
    Ok(StatusCode::ACCEPTED)
}

/// GET /api/v1/import/strava/{id} — where the import stands.
pub async fn status(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<Progress>, AppError> {
    let uid = require_user(&state, &jar).await?;
    Ok(Json(state.imports.of::<Job>().status(&uid, &id)?))
}
