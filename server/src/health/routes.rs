//! HTTP routes of the Apple Health import (signed-in user only).

use super::job::{lock, run, scan, Job, Progress, RunRequest};
use crate::auth::{require_user, require_user_limited};
use crate::error::AppError;
use crate::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::io::AsyncWriteExt;

/// The biggest export accepted (they can weigh gigabytes: the body is streamed to disk).
pub const MAX_UPLOAD: u64 = 4 * 1024 * 1024 * 1024;

fn find(state: &AppState, uid: &str, id: &str) -> Result<Arc<Mutex<Job>>, AppError> {
    let job = lock(&state.health_jobs)
        .get(id)
        .cloned()
        .ok_or(AppError::NotFound)?;
    if lock(&job).user_id != uid {
        return Err(AppError::NotFound);
    }
    Ok(job)
}

/// POST /api/v1/import/health — the zip (or `export.xml`) as the body. Answers with what it holds.
pub async fn upload(
    State(state): State<AppState>,
    jar: CookieJar,
    body: Body,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "health").await?;
    // One waiting export per person: the previous one goes.
    let old: Vec<(String, Arc<Mutex<Job>>)> = lock(&state.health_jobs)
        .iter()
        .filter(|(_, j)| {
            let j = lock(j);
            j.user_id == uid && j.progress.state != "running"
        })
        .map(|(k, j)| (k.clone(), j.clone()))
        .collect();
    for (k, j) in old {
        lock(&state.health_jobs).remove(&k);
        let _ = std::fs::remove_file(&lock(&j).path);
    }
    let dir = crate::strava::routes::dir(&state);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = dir.join(format!("{id}.health"));
    let mut file = tokio::fs::File::create(&path)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let mut body = body;
    let mut size = 0u64;
    let written: Result<(), AppError> = async {
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|e| AppError::BadRequest(e.to_string()))?;
            if let Some(data) = frame.data_ref() {
                size += data.len() as u64;
                if size > MAX_UPLOAD {
                    return Err(AppError::BadRequest("this export is too big".into()));
                }
                file.write_all(data)
                    .await
                    .map_err(|e| AppError::Internal(e.to_string()))?;
            }
        }
        file.flush()
            .await
            .map_err(|e| AppError::Internal(e.to_string()))
    }
    .await;
    drop(file);
    if let Err(e) = written {
        let _ = std::fs::remove_file(&path);
        return Err(e);
    }
    let p = path.clone();
    let scanned = tokio::task::spawn_blocking(move || scan(&p))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let scanned = match scanned {
        Ok(s) => s,
        Err(e) => {
            let _ = std::fs::remove_file(&path);
            return Err(AppError::BadRequest(e.to_string()));
        }
    };
    let progress = Progress {
        state: "analyzed".into(),
        total: scanned.total as usize,
        ..Default::default()
    };
    lock(&state.health_jobs).insert(
        id.clone(),
        Arc::new(Mutex::new(Job {
            user_id: uid,
            path,
            progress,
        })),
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "scan": scanned })),
    ))
}

/// POST /api/v1/import/health/{id}/run — starts the import; it goes on in the background.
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

/// GET /api/v1/import/health/{id} — where the import stands.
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
