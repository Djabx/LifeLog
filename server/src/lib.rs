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
pub mod hlc;
pub mod imports;
pub mod look;
pub mod manifest;
pub mod merge_links;
pub mod net;
pub mod outhooks;
pub mod schedule;
pub mod secret;
pub mod sourced;
pub mod traces;
pub mod units;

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
    /// Sign-in calls per address, and failed webhook calls per address (unknown callers).
    pub sign_in_limit: auth::RateLimiter,
    pub hook_misses: auth::RateLimiter,
    /// Encrypts the connectors' links, passwords and tokens. `None` if the key file cannot be read.
    pub secrets: Option<secret::SecretBox>,
    /// Client for reading calendars.
    pub http: reqwest::Client,
    /// Client for the outgoing webhooks (no redirects, short timeout).
    pub hooks_http: reqwest::Client,
    /// Live connectors' readings in progress and failing accounts.
    pub engine: connector::Engine,
    /// File imports being run (or waiting to be), by job type then id.
    pub imports: imports::Registry,
}

impl std::ops::Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub async fn new(config: config::Config) -> anyhow::Result<Self> {
        Self::with_http(config, net::client()).await
    }

    /// With another HTTP client for reading calendars (the tests point it at local servers).
    pub async fn with_http(config: config::Config, http: reqwest::Client) -> anyhow::Result<Self> {
        net::set_policy(config.allow_private.clone());
        let db = db::Db::connect(&config.database_url).await?;
        let webauthn = auth::passkey::build(&config.public_url)?;
        let secrets = match secret::SecretBox::load_or_create(&config.secret_key_file) {
            Ok(s) => Some(s),
            Err(e) => {
                tracing::warn!("connector secrets disabled (calendars, forges, Lichess): {e:#}");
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
            sign_in_limit: auth::RateLimiter::new(30),
            hook_misses: auth::RateLimiter::new(20),
            secrets,
            http,
            hooks_http: outhooks::send::client(config.webhooks_local_targets),
            engine: Default::default(),
            imports: Default::default(),
            config,
        }));
        imports::cleanup(&state);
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

/// What the app needs and nothing else: its own scripts (and the SQLite WebAssembly module), its
/// own styles (Svelte sets some `style` attributes), pictures from itself, data: and blob: (plus
/// OpenStreetMap tiles, which the trace viewer only asks for once turned on), and
/// connections to the server it came from. No framing, no plugins, no `<base>` tricks.
pub const CONTENT_SECURITY_POLICY: &str =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; \
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org; \
connect-src 'self'; \
worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; \
form-action 'self'; frame-ancestors 'none'";

/// Security headers on every answer that does not set its own (blobs keep their `sandbox`
/// policy). `Strict-Transport-Security` only when the public address is https.
async fn security_headers(hsts: bool, req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    let mut set = |name: header::HeaderName, value: &'static str| {
        if !h.contains_key(&name) {
            h.insert(name, HeaderValue::from_static(value));
        }
    };
    set(header::CONTENT_SECURITY_POLICY, CONTENT_SECURITY_POLICY);
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(header::X_FRAME_OPTIONS, "DENY");
    set(header::REFERRER_POLICY, "no-referrer");
    if hsts {
        set(header::STRICT_TRANSPORT_SECURITY, "max-age=31536000");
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
        .merge(imports::routes())
        .route("/export", get(api::export_data))
        .route("/tiles/{id}/events", post(api::add_event))
        .route("/tokens", get(api::list_tokens).post(api::create_token))
        .route("/tokens/{id}", delete(api::revoke_token))
        .route(
            "/connectors/{id}/accounts",
            get(accounts::accounts).post(accounts::add_account),
        )
        .route(
            "/connectors/{id}/accounts/{account}",
            delete(accounts::remove_account).patch(accounts::replace_secrets),
        )
        .route(
            "/connectors/{id}/accounts/{account}/streams",
            get(accounts::account_streams),
        )
        .route(
            "/connectors/{id}/accounts/{account}/diagnostics",
            get(accounts::diagnostics),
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
            "/connectors/{id}/links/{link}/reimport",
            post(accounts::reimport_link),
        )
        .route(
            "/connectors/{id}/links/{link}/settings",
            patch(accounts::set_link_settings),
        )
        .route("/tiles/merge-links", post(merge_links::merge))
        .route("/tiles/unmerge-links", post(merge_links::unmerge))
        .route("/schedules", get(schedule::list))
        .route("/schedules/{kind}", put(schedule::set))
        .route(
            "/outhooks",
            get(outhooks::routes::list).post(outhooks::routes::create),
        )
        .route("/outhooks/preview", post(outhooks::routes::preview))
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
        .route("/oidc/{provider}/start", get(auth::oidc::start))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::limit_sign_in,
        ));

    let hooks = Router::new()
        .route("/", post(api::hook_header))
        .route("/{token}", post(api::hook_url))
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::limit_hook_misses,
        ));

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

    let hsts = state.config.secure_cookies();
    app.layer(middleware::from_fn(move |req, next| {
        security_headers(hsts, req, next)
    }))
    .layer(tower_http::trace::TraceLayer::new_for_http())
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
