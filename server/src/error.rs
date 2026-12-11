use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

/// Turns a validation failure into a 400: its code when it has one, otherwise its whole error chain.
pub fn bad(e: anyhow::Error) -> AppError {
    match coded_in(&e) {
        Some(c) => AppError::Coded(c.clone()),
        None => AppError::BadRequest(format!("{e:#}")),
    }
}

/// An error the app can translate: a stable `code`, the values its text needs, and the text in
/// French as a fallback (what an older app, or a person reading the log, sees).
#[derive(Debug, Clone, thiserror::Error)]
#[error("{text}")]
pub struct Coded {
    pub code: &'static str,
    pub args: serde_json::Map<String, serde_json::Value>,
    pub text: String,
}

impl Coded {
    pub fn new(code: &'static str, text: impl Into<String>) -> Self {
        Self {
            code,
            args: Default::default(),
            text: text.into(),
        }
    }

    /// Adds a value for the translated text (`{name}`…).
    pub fn with(mut self, key: &str, value: impl serde::Serialize) -> Self {
        self.args.insert(key.into(), serde_json::json!(value));
        self
    }
}

/// A [`Coded`] error as an `anyhow` one, to `bail!` or `ok_or_else` with.
pub fn coded(code: &'static str, text: impl Into<String>) -> anyhow::Error {
    Coded::new(code, text).into()
}

fn coded_in(e: &anyhow::Error) -> Option<&Coded> {
    e.chain().find_map(|c| c.downcast_ref::<Coded>())
}

/// How a failed reading is kept in a source's `last_error`: `{"code","args","text"}` when the
/// failure has a code (the app translates it), otherwise the plain text of the error.
pub fn describe(e: &anyhow::Error) -> String {
    match coded_in(e) {
        Some(c) => {
            serde_json::json!({ "code": c.code, "args": c.args, "text": c.text }).to_string()
        }
        None => format!("{e:#}"),
    }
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
    #[error("{}", .0.text)]
    Coded(Coded),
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

impl From<Coded> for AppError {
    fn from(c: Coded) -> Self {
        AppError::Coded(c)
    }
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
            AppError::BadRequest(_) | AppError::Coded(_) => StatusCode::BAD_REQUEST,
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
        let body = match &self {
            AppError::Coded(c) => {
                serde_json::json!({ "error": msg, "code": c.code, "args": c.args })
            }
            _ => serde_json::json!({ "error": msg }),
        };
        (status, Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_coded_failure_is_described_with_its_code_and_values() {
        let e = anyhow::Error::from(
            Coded::new("lichess.status", "Lichess a répondu 500").with("status", 500),
        )
        .context("while reading");
        let d: serde_json::Value = serde_json::from_str(&describe(&e)).unwrap();
        assert_eq!(d["code"], "lichess.status");
        assert_eq!(d["args"]["status"], 500);
        assert_eq!(d["text"], "Lichess a répondu 500");
    }

    #[test]
    fn a_failure_without_a_code_stays_plain_text() {
        let e = anyhow::anyhow!("boom").context("outer");
        assert_eq!(describe(&e), "outer: boom");
    }

    #[test]
    fn bad_keeps_the_code_of_a_validation_error() {
        assert!(matches!(bad(coded("x.y", "t")), AppError::Coded(c) if c.code == "x.y"));
        assert!(matches!(bad(anyhow::anyhow!("plain")), AppError::BadRequest(m) if m == "plain"));
    }
}
