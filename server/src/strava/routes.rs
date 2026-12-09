//! HTTP routes of the Strava export import (signed-in user only).

use super::{lock, open_export, run, summarize, Job, Progress, RunRequest};
use crate::auth::{require_user, require_user_limited};
use crate::error::AppError;
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

fn find(state: &AppState, uid: &str, id: &str) -> Result<Arc<Mutex<Job>>, AppError> {
    let job = lock(&state.strava_jobs)
        .get(id)
        .cloned()
        .ok_or(AppError::NotFound)?;
    if lock(&job).user_id != uid {
        return Err(AppError::NotFound);
    }
    Ok(job)
}

/// Where uploaded exports wait: next to the attached files, emptied at startup.
pub fn dir(state: &AppState) -> std::path::PathBuf {
    state.config.attachments_dir.join(".imports")
}

/// POST /api/v1/import/strava — the zip as the body. Answers with what it holds.
pub async fn upload(
    State(state): State<AppState>,
    jar: CookieJar,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "strava").await?;
    // One waiting export per person: the previous one goes.
    let old: Vec<(String, Arc<Mutex<Job>>)> = lock(&state.strava_jobs)
        .iter()
        .filter(|(_, j)| {
            let j = lock(j);
            j.user_id == uid && j.progress.state != "running"
        })
        .map(|(k, j)| (k.clone(), j.clone()))
        .collect();
    for (k, j) in old {
        lock(&state.strava_jobs).remove(&k);
        let _ = std::fs::remove_file(&lock(&j).path);
    }
    let dir = dir(&state);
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
    lock(&state.strava_jobs).insert(
        id.clone(),
        Arc::new(Mutex::new(Job {
            user_id: uid,
            path,
            activities: acts,
            progress,
        })),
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
    let job = find(&state, &uid, &id)?;
    {
        let mut j = lock(&job);
        if j.progress.state != "analyzed" {
            return Err(AppError::Conflict(
                "this import has already been started".into(),
            ));
        }
        j.progress.state = "running".into();
    }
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
    let job = find(&state, &uid, &id)?;
    let p = lock(&job).progress.clone();
    Ok(Json(p))
}

/// Empties the folder of waiting exports (a restart loses the jobs, not the disk space).
pub fn cleanup(state: &AppState) {
    let _ = std::fs::remove_dir_all(dir(state));
}
