//! Serveur de synchronisation LifeLog.

pub mod accounts;
pub mod api;
pub mod auth;
pub mod blobs;
pub mod config;
pub mod connector;
pub mod db;
pub mod dedupe;
pub mod error;
pub mod export;
pub mod forges;
pub mod hlc;
pub mod imports;
pub mod look;
pub mod manifest;
pub mod merge_links;
pub mod outhooks;
pub mod schedule;
pub mod traces;

// The connectors that live in `../connectors/<id>/server` (see build.rs).
include!(concat!(env!("OUT_DIR"), "/connector_modules.rs"));

use axum::extract::Request;
use axum::http::{header, HeaderValue};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{delete, get, patch, post, put};
use axum::Router;
use std::sync::Arc;
use std::time::Duration;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;

#[derive(Clone)]
pub struct AppState(Arc<Inner>);

pub struct Inner {
    pub config: config::Config,
    pub db: db::Db,
    pub hlc: hlc::Hlc,
    pub webauthn: webauthn_rs::Webauthn,
    pub webauthn_pending: auth::Ephemeral<auth::passkey::Pending>,
    pub oidc_pending: auth::Ephemeral<auth::oidc::Pending>,
    pub oidc_metadata: auth::oidc::MetadataCache,
    pub rate_limit: auth::RateLimiter,
    /// Encrypts calendar links and passwords. `None` if the key file cannot be read.
    pub secrets: Option<calendar::secret::SecretBox>,
    /// Client for reading calendars.
    pub http: reqwest::Client,
    /// Client for the outgoing webhooks (no redirects, short timeout).
    pub hooks_http: reqwest::Client,
    /// Live connectors' readings in progress and failing accounts.
    pub engine: connector::Engine,
    /// Strava exports being imported (or waiting to be), by id.
    pub strava_jobs: imports::Jobs<strava::Job>,
    pub health_jobs: imports::Jobs<health::Job>,
}

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub async fn new(config: config::Config) -> anyhow::Result<Self> {
        Self::with_http(config, calendar::fetch::client()).await
    }

    /// With another HTTP client for reading calendars (the tests point it at local servers).
    pub async fn with_http(config: config::Config, http: reqwest::Client) -> anyhow::Result<Self> {
        let db = db::Db::connect(&config.database_url).await?;
        let webauthn = auth::passkey::build(&config.public_url)?;
        let secrets = match calendar::secret::SecretBox::load_or_create(&config.secret_key_file) {
            Ok(s) => Some(s),
            Err(e) => {
                tracing::warn!("linked calendars disabled: {e:#}");
                None
            }
        };
        let state = Self(Arc::new(Inner {
            db,
            hlc: hlc::Hlc::new(),
            webauthn,
            webauthn_pending: auth::Ephemeral::new(Duration::from_secs(300)),
            oidc_pending: auth::Ephemeral::new(Duration::from_secs(600)),
            oidc_metadata: Default::default(),
            rate_limit: auth::RateLimiter::new(60),
            secrets,
            http,
            hooks_http: outhooks::send::client(),
            engine: Default::default(),
            strava_jobs: Default::default(),
            health_jobs: Default::default(),
            config,
        }));
        imports::cleanup(&state);
        if state.secrets.is_some() {
            if let Err(e) = calendar::accounts::adopt(&state).await {
                tracing::warn!("CalDAV accounts: {e:#}");
            }
        }
        Ok(state)
    }
}

/// Cache policy for the PWA files.
///
/// Files under `assets/` have a content hash in their name: cached for good. Everything else
/// (`index.html`, `sw.js`, the manifest, icons) must be revalidated, otherwise an installed PWA
/// never sees a new version. `Last-Modified` cannot be trusted for that: in the Nix store every
/// file is dated 1970, so a conditional request would get a `304` after an upgrade. We drop it
/// (and ignore `If-Modified-Since`) so the browser always gets the current file.
async fn static_cache(mut req: Request, next: Next) -> Response {
    let hashed = req.uri().path().contains("/assets/");
    req.headers_mut().remove(header::IF_MODIFIED_SINCE);
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    if hashed {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    } else {
        headers.remove(header::LAST_MODIFIED);
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    }
    res
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/health", get(api::health))
        .route("/me", get(api::me))
        .route("/identities/{id}", delete(api::delete_identity))
        .route("/changes", get(api::pull).post(api::push))
        .route("/blobs", get(blobs::usage))
        .route("/blobs/{sha}", get(blobs::get).put(blobs::put))
        .route("/import", post(api::import))
        .route("/import/strava", post(strava::routes::upload))
        .route("/import/strava/{id}", get(strava::routes::status))
        .route("/import/strava/{id}/run", post(strava::routes::start))
        .route("/import/health", post(health::routes::upload))
        .route("/import/health/{id}", get(health::routes::status))
        .route("/import/health/{id}/run", post(health::routes::start))
        .route("/export", get(api::export_data))
        .route("/trackers/{id}/events", post(api::add_event))
        .route("/tokens", get(api::list_tokens).post(api::create_token))
        .route("/tokens/{id}", delete(api::revoke_token))
        .route(
            "/calendars",
            get(calendar::routes::list).post(calendar::routes::create),
        )
        .route(
            "/caldav-accounts",
            get(calendar::routes::accounts).post(calendar::routes::add_account),
        )
        .route(
            "/caldav-accounts/{id}",
            delete(calendar::routes::remove_account),
        )
        .route(
            "/caldav-accounts/{id}/calendars",
            get(calendar::routes::account_calendars),
        )
        .route("/calendars/preview", post(calendar::routes::preview))
        .route(
            "/calendars/{id}",
            patch(calendar::routes::update).delete(calendar::routes::remove),
        )
        .route(
            "/calendars/{id}/settings",
            patch(calendar::routes::set_settings),
        )
        .route("/calendars/{id}/sync", post(calendar::routes::sync_now))
        .route("/calendars/{id}/reimport", post(calendar::routes::reimport))
        .route(
            "/forges",
            get(forges::routes::list).post(forges::routes::create),
        )
        .route(
            "/forge-accounts",
            get(forges::routes::accounts).post(forges::routes::add_account),
        )
        .route(
            "/forge-accounts/{id}",
            patch(forges::routes::update_account).delete(forges::routes::remove_account),
        )
        .route(
            "/forges/{id}",
            patch(forges::routes::update).delete(forges::routes::remove),
        )
        .route("/forges/{id}/sync", post(forges::routes::sync_now))
        .route("/forges/{id}/reimport", post(forges::routes::reimport))
        .route(
            "/lichess",
            get(lichess::routes::get)
                .put(lichess::routes::put)
                .delete(lichess::routes::remove),
        )
        .route("/lichess/sync", post(lichess::routes::sync_now))
        .route(
            "/connectors/{id}/accounts",
            get(accounts::accounts).post(accounts::add_account),
        )
        .route(
            "/connectors/{id}/accounts/{account}",
            delete(accounts::remove_account),
        )
        .route(
            "/connectors/{id}/accounts/{account}/sync",
            post(accounts::sync_account),
        )
        .route(
            "/connectors/{id}/links",
            get(accounts::links).post(accounts::add_link),
        )
        .route(
            "/connectors/{id}/links/{link}",
            delete(accounts::remove_link),
        )
        .route(
            "/connectors/{id}/links/{link}/settings",
            patch(accounts::set_link_settings),
        )
        .route("/trackers/merge-links", post(merge_links::merge))
        .route("/trackers/unmerge-links", post(merge_links::unmerge))
        .route("/schedules", get(schedule::list))
        .route("/schedules/{kind}", put(schedule::set))
        .route(
            "/outhooks",
            get(outhooks::routes::list).post(outhooks::routes::create),
        )
        .route(
            "/outhooks/{id}",
            patch(outhooks::routes::update).delete(outhooks::routes::remove),
        )
        .route("/outhooks/{id}/test", post(outhooks::routes::test))
        .route(
            "/outhooks/{id}/deliveries",
            get(outhooks::routes::deliveries),
        )
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));

    let auth_routes = Router::new()
        .route("/logout", post(api::logout))
        .route(
            "/passkey/register/start",
            post(auth::passkey::register_start),
        )
        .route(
            "/passkey/register/finish",
            post(auth::passkey::register_finish),
        )
        .route("/passkey/login/start", post(auth::passkey::login_start))
        .route("/passkey/login/finish", post(auth::passkey::login_finish))
        .route("/oidc/callback", get(auth::oidc::callback))
        .route("/oidc/{provider}/start", get(auth::oidc::start));

    let hooks = Router::new()
        .route("/", post(api::hook_header))
        .route("/{token}", post(api::hook_url))
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024));

    let mut app = Router::new()
        .nest("/api/v1", api)
        .nest("/auth", auth_routes)
        .nest("/hooks", hooks);

    if let Some(dir) = &state.config.static_dir {
        let index = dir.join("index.html");
        let files = Router::new()
            .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)))
            .layer(middleware::from_fn(static_cache));
        app = app.fallback_service(files);
    }

    app.layer(tower_http::trace::TraceLayer::new_for_http())
        .with_state(state)
}

/// RFC 3339 UTC timestamp with millisecond precision, the format used everywhere on the wire.
pub fn iso(t: chrono::DateTime<chrono::Utc>) -> String {
    t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Name-based UUIDv8 (SHA-256 of `name`), the recipe shared with the app (`nameUuid`): the
/// same input gives the same id on both sides.
pub fn name_uuid(name: &str) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(name.as_bytes());
    let mut b = [0u8; 16];
    b.copy_from_slice(&d[..16]);
    b[6] = (b[6] & 0x0f) | 0x80; // UUID version 8 (custom)
    b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
    uuid::Uuid::from_bytes(b).to_string()
}

/// Locks a mutex, carrying on with its data if another thread panicked while holding it:
/// the in-memory state behind these locks (rate limits, sessions, clock, running jobs) stays
/// valid after a panic, and one failed request must not take every later one down with it.
pub(crate) fn lock<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::lock;
    use std::sync::{Arc, Mutex};

    #[test]
    fn lock_survives_a_poisoned_mutex() {
        let m = Arc::new(Mutex::new(1));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("poison it");
        })
        .join();
        assert!(m.is_poisoned());
        assert_eq!(*lock(&m), 1);
    }
}
