use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

/// Turns a validation failure into a 400 carrying its whole error chain.
pub fn bad(e: anyhow::Error) -> AppError {
    AppError::BadRequest(format!("{e:#}"))
}

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("non authentifié")]
    Unauthorized,
    #[error("interdit : {0}")]
    Forbidden(String),
    #[error("introuvable")]
    NotFound,
    #[error("requête invalide : {0}")]
    BadRequest(String),
    #[error("conflit : {0}")]
    Conflict(String),
    #[error("fichier trop gros (limite : {0} octets)")]
    TooLarge(u64),
    #[error("espace plein : la limite des fichiers joints est atteinte")]
    QuotaFull,
    #[error("trop de requêtes")]
    TooManyRequests,
    #[error("erreur interne : {0}")]
    Internal(String),
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        AppError::Internal(format!("{e:#}"))
    }
}
impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        AppError::Internal(e.to_string())
    }
}
impl From<serde_json::Error> for AppError {
    fn from(e: serde_json::Error) -> Self {
        AppError::BadRequest(e.to_string())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = match &self {
            AppError::Unauthorized => StatusCode::UNAUTHORIZED,
            AppError::Forbidden(_) => StatusCode::FORBIDDEN,
            AppError::NotFound => StatusCode::NOT_FOUND,
            AppError::BadRequest(_) => StatusCode::BAD_REQUEST,
            AppError::Conflict(_) => StatusCode::CONFLICT,
            AppError::TooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            AppError::QuotaFull => StatusCode::INSUFFICIENT_STORAGE,
            AppError::TooManyRequests => StatusCode::TOO_MANY_REQUESTS,
            AppError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        if status == StatusCode::INTERNAL_SERVER_ERROR {
            tracing::error!("{self}");
        }
        let msg = match &self {
            AppError::Internal(_) => "erreur interne".to_string(),
            other => other.to_string(),
        };
        (status, Json(serde_json::json!({ "error": msg }))).into_response()
    }
}
