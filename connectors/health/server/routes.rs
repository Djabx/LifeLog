//! HTTP routes of the Apple Health import (signed-in user only).

use super::job::{run, scan, Job, Progress, RunRequest};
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
use tokio::io::AsyncWriteExt;

/// The biggest export accepted (they can weigh gigabytes: the body is streamed to disk).
pub const MAX_UPLOAD: u64 = 4 * 1024 * 1024 * 1024;

/// POST /api/v1/import/health — the zip (or `export.xml`) as the body. Answers with what it holds.
pub async fn upload(
    State(state): State<AppState>,
    jar: CookieJar,
    body: Body,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let uid = require_user_limited(&state, &jar, "health").await?;
    // One waiting export per person: the previous one goes.
    state.imports.of::<Job>().drop_waiting(&uid);
    let dir = crate::imports::dir(&state);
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
    state.imports.of::<Job>().insert(
        &id,
        Job {
            user_id: uid,
            path,
            progress,
        },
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
    let job = state.imports.of::<Job>().start(&uid, &id)?;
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
    Ok(Json(state.imports.of::<Job>().status(&uid, &id)?))
}
