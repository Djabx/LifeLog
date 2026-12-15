//! Accounts, sessions and API tokens. No password: passkeys or OIDC only.

pub mod oidc;
pub mod passkey;

use crate::db::{now, Db};
use crate::error::AppError;
use crate::AppState;
use anyhow::Result;
use axum::http::HeaderMap;
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::Engine;
use rand::TryRng;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const SESSION_COOKIE: &str = "lifelog_session";
const SESSION_DAYS: i64 = 90;

/// 256 random bits, base64url-encoded.
pub fn random_token(prefix: &str) -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .expect("system random generator unavailable");
    format!(
        "{prefix}{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
    )
}

pub fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct User {
    pub id: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IdentityInfo {
    pub id: String,
    pub kind: String,
    pub provider: String,
    pub label: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TokenInfo {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub tile_id: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

/// Authenticated API token.
#[derive(Debug, Clone)]
pub struct ApiToken {
    pub id: String,
    pub user_id: String,
    pub scope: String,
    pub tile_id: Option<String>,
}

impl Db {
    pub async fn create_user(&self, display_name: Option<&str>) -> Result<User> {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO app_user (id, display_name, created_at) VALUES ($1, $2, $3)")
            .bind(&id)
            .bind(display_name.map(str::to_string))
            .bind(now())
            .execute(&self.pool)
            .await?;
        Ok(User {
            id,
            display_name: display_name.map(str::to_string),
        })
    }

    pub async fn get_user(&self, id: &str) -> Result<Option<User>> {
        Ok(
            sqlx::query("SELECT id, display_name FROM app_user WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?
                .map(|r| User {
                    id: r.get("id"),
                    display_name: r.get("display_name"),
                }),
        )
    }

    pub async fn add_identity(
        &self,
        user_id: &str,
        kind: &str,
        provider: &str,
        subject: &str,
        label: Option<&str>,
        credential: Option<&str>,
    ) -> Result<()> {
        sqlx::query(
            "INSERT INTO identity (id, user_id, kind, provider, subject, label, credential, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(uuid::Uuid::now_v7().to_string())
        .bind(user_id)
        .bind(kind)
        .bind(provider)
        .bind(subject)
        .bind(label.map(str::to_string))
        .bind(credential.map(str::to_string))
        .bind(now())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// User linked to an identity (provider, subject), and updates its last-used date.
    /// Fills in the account name and the identity label if they are still empty.
    pub async fn fill_profile(
        &self,
        user_id: &str,
        provider: &str,
        subject: &str,
        name: Option<&str>,
        email: Option<&str>,
    ) -> Result<()> {
        if let Some(name) = name {
            sqlx::query(
                "UPDATE app_user SET display_name = $1 WHERE id = $2 AND display_name IS NULL",
            )
            .bind(name)
            .bind(user_id)
            .execute(&self.pool)
            .await?;
        }
        if let Some(email) = email {
            sqlx::query(
                "UPDATE identity SET label = $1 WHERE provider = $2 AND subject = $3 AND label IS NULL",
            )
            .bind(email)
            .bind(provider)
            .bind(subject)
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }

    pub async fn find_identity(
        &self,
        provider: &str,
        subject: &str,
    ) -> Result<Option<(String, Option<String>)>> {
        let row = sqlx::query(
            "SELECT user_id, credential FROM identity WHERE provider = $1 AND subject = $2",
        )
        .bind(provider)
        .bind(subject)
        .fetch_optional(&self.pool)
        .await?;
        if row.is_some() {
            sqlx::query(
                "UPDATE identity SET last_used_at = $1 WHERE provider = $2 AND subject = $3",
            )
            .bind(now())
            .bind(provider)
            .bind(subject)
            .execute(&self.pool)
            .await?;
        }
        Ok(row.map(|r| (r.get("user_id"), r.get("credential"))))
    }

    pub async fn update_credential(
        &self,
        provider: &str,
        subject: &str,
        credential: &str,
    ) -> Result<()> {
        sqlx::query("UPDATE identity SET credential = $1 WHERE provider = $2 AND subject = $3")
            .bind(credential)
            .bind(provider)
            .bind(subject)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn passkeys_of(&self, user_id: &str) -> Result<Vec<String>> {
        Ok(
            sqlx::query("SELECT credential FROM identity WHERE user_id = $1 AND kind = 'passkey'")
                .bind(user_id)
                .fetch_all(&self.pool)
                .await?
                .iter()
                .filter_map(|r| r.get::<Option<String>, _>("credential"))
                .collect(),
        )
    }

    pub async fn identities(&self, user_id: &str) -> Result<Vec<IdentityInfo>> {
        Ok(sqlx::query(
            "SELECT id, kind, provider, label, created_at, last_used_at FROM identity WHERE user_id = $1 ORDER BY created_at",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|r| IdentityInfo {
            id: r.get("id"),
            kind: r.get("kind"),
            provider: r.get("provider"),
            label: r.get("label"),
            created_at: r.get("created_at"),
            last_used_at: r.get("last_used_at"),
        })
        .collect())
    }

    /// Removes an identity, except the last one (you cannot lock yourself out).
    pub async fn delete_identity(&self, user_id: &str, id: &str) -> Result<bool> {
        let count: i64 = sqlx::query("SELECT COUNT(*) AS n FROM identity WHERE user_id = $1")
            .bind(user_id)
            .fetch_one(&self.pool)
            .await?
            .get("n");
        if count <= 1 {
            return Ok(false);
        }
        let r = sqlx::query("DELETE FROM identity WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(r.rows_affected() > 0)
    }

    pub async fn create_session(&self, user_id: &str) -> Result<String> {
        let token = random_token("");
        let expires = chrono::Utc::now() + chrono::Duration::days(SESSION_DAYS);
        sqlx::query("INSERT INTO session (token_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)")
            .bind(hash_token(&token))
            .bind(user_id)
            .bind(now())
            .bind(expires.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
            .execute(&self.pool)
            .await?;
        Ok(token)
    }

    pub async fn session_user(&self, token: &str) -> Result<Option<String>> {
        Ok(
            sqlx::query("SELECT user_id FROM session WHERE token_hash = $1 AND expires_at > $2")
                .bind(hash_token(token))
                .bind(now())
                .fetch_optional(&self.pool)
                .await?
                .map(|r| r.get("user_id")),
        )
    }

    pub async fn delete_session(&self, token: &str) -> Result<()> {
        sqlx::query("DELETE FROM session WHERE token_hash = $1")
            .bind(hash_token(token))
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn purge_sessions(&self) -> Result<()> {
        sqlx::query("DELETE FROM session WHERE expires_at <= $1")
            .bind(now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn create_token(
        &self,
        user_id: &str,
        name: &str,
        scope: &str,
        tile_id: Option<&str>,
    ) -> Result<(TokenInfo, String)> {
        let token = random_token("lt_");
        let info = TokenInfo {
            id: uuid::Uuid::now_v7().to_string(),
            name: name.to_string(),
            scope: scope.to_string(),
            tile_id: tile_id.map(str::to_string),
            created_at: now(),
            last_used_at: None,
        };
        sqlx::query(
            "INSERT INTO api_token (id, user_id, name, token_hash, scope, tile_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(&info.id)
        .bind(user_id)
        .bind(&info.name)
        .bind(hash_token(&token))
        .bind(&info.scope)
        .bind(info.tile_id.clone())
        .bind(&info.created_at)
        .execute(&self.pool)
        .await?;
        Ok((info, token))
    }

    pub async fn tokens(&self, user_id: &str) -> Result<Vec<TokenInfo>> {
        Ok(sqlx::query(
            "SELECT id, name, scope, tile_id, created_at, last_used_at FROM api_token WHERE user_id = $1 ORDER BY created_at",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|r| TokenInfo {
            id: r.get("id"),
            name: r.get("name"),
            scope: r.get("scope"),
            tile_id: r.get("tile_id"),
            created_at: r.get("created_at"),
            last_used_at: r.get("last_used_at"),
        })
        .collect())
    }

    pub async fn revoke_token(&self, user_id: &str, id: &str) -> Result<bool> {
        Ok(
            sqlx::query("DELETE FROM api_token WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    pub async fn token_auth(&self, token: &str) -> Result<Option<ApiToken>> {
        let row =
            sqlx::query("SELECT id, user_id, scope, tile_id FROM api_token WHERE token_hash = $1")
                .bind(hash_token(token))
                .fetch_optional(&self.pool)
                .await?;
        let Some(r) = row else { return Ok(None) };
        let t = ApiToken {
            id: r.get("id"),
            user_id: r.get("user_id"),
            scope: r.get("scope"),
            tile_id: r.get("tile_id"),
        };
        sqlx::query("UPDATE api_token SET last_used_at = $1 WHERE id = $2")
            .bind(now())
            .bind(&t.id)
            .execute(&self.pool)
            .await?;
        Ok(Some(t))
    }
}

/// Session cookie.
pub fn session_cookie(state: &AppState, token: String) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token))
        .path("/")
        .http_only(true)
        .secure(state.config.secure_cookies())
        .same_site(SameSite::Lax)
        .max_age(time_days(SESSION_DAYS))
        .build()
}

fn time_days(d: i64) -> time::Duration {
    time::Duration::days(d)
}

/// Signed-in user, rate-limited per `scope` (429 beyond the quota).
pub async fn require_user_limited(
    state: &AppState,
    jar: &CookieJar,
    scope: &str,
) -> Result<String, AppError> {
    let uid = require_user(state, jar).await?;
    if !state.rate_limit.check(&format!("{scope}:{uid}")) {
        return Err(AppError::TooManyRequests);
    }
    Ok(uid)
}

/// Signed-in user (session cookie), or 401.
pub async fn require_user(state: &AppState, jar: &CookieJar) -> Result<String, AppError> {
    let Some(c) = jar.get(SESSION_COOKIE) else {
        return Err(AppError::Unauthorized);
    };
    state
        .db
        .session_user(c.value())
        .await?
        .ok_or(AppError::Unauthorized)
}

pub async fn optional_user(state: &AppState, jar: &CookieJar) -> Result<Option<String>, AppError> {
    match jar.get(SESSION_COOKIE) {
        Some(c) => Ok(state.db.session_user(c.value()).await?),
        None => Ok(None),
    }
}

pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(axum::http::header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::trim)
}

/// Can an account be created this way?
pub fn may_register(state: &AppState, provider: Option<&str>) -> bool {
    if !state.config.registration_enabled {
        return false;
    }
    match provider {
        None => state.config.passkey.allow_registration,
        Some(p) => state
            .config
            .oidc
            .get(p)
            .map(|o| o.allow_registration)
            .unwrap_or(false),
    }
}

/// Most entries an [`Ephemeral`] store or a [`RateLimiter`] keeps.
const MAX_PENDING: usize = 10_000;

/// Small in-memory store with limited lifetime (WebAuthn challenges, OIDC states).
pub struct Ephemeral<T> {
    items: Mutex<HashMap<String, (Instant, T)>>,
    ttl: Duration,
}

impl<T> Ephemeral<T> {
    pub fn new(ttl: Duration) -> Self {
        Self {
            items: Mutex::new(HashMap::new()),
            ttl,
        }
    }
    pub fn put(&self, key: String, value: T) {
        let mut m = crate::lock(&self.items);
        let ttl = self.ttl;
        m.retain(|_, (t, _)| t.elapsed() < ttl);
        if m.len() >= MAX_PENDING {
            // Full of live entries: the oldest one goes, not everybody's.
            if let Some(oldest) = m
                .iter()
                .min_by_key(|(_, (t, _))| *t)
                .map(|(k, _)| k.clone())
            {
                m.remove(&oldest);
            }
        }
        m.insert(key, (Instant::now(), value));
    }
    pub fn take(&self, key: &str) -> Option<T> {
        let mut m = crate::lock(&self.items);
        m.remove(key)
            .filter(|(t, _)| t.elapsed() < self.ttl)
            .map(|(_, v)| v)
    }
}

/// Simple per-key rate limiter (sliding one-minute window).
pub struct RateLimiter {
    hits: Mutex<HashMap<String, Vec<Instant>>>,
    per_minute: usize,
}

impl RateLimiter {
    pub fn new(per_minute: usize) -> Self {
        Self {
            hits: Mutex::new(HashMap::new()),
            per_minute,
        }
    }

    /// Counts a call and says whether it is within the quota.
    pub fn check(&self, key: &str) -> bool {
        let mut m = crate::lock(&self.hits);
        Self::make_room(&mut m, key);
        let v = m.entry(key.to_string()).or_default();
        v.retain(|t| t.elapsed() < WINDOW);
        if v.len() >= self.per_minute {
            return false;
        }
        v.push(Instant::now());
        true
    }

    /// Whether the key is still within its quota, without counting a call.
    pub fn allows(&self, key: &str) -> bool {
        let m = crate::lock(&self.hits);
        m.get(key)
            .map(|v| v.iter().filter(|t| t.elapsed() < WINDOW).count() < self.per_minute)
            .unwrap_or(true)
    }

    /// Counts a call without asking (used after the fact, for failures).
    pub fn record(&self, key: &str) {
        let mut m = crate::lock(&self.hits);
        Self::make_room(&mut m, key);
        let v = m.entry(key.to_string()).or_default();
        v.retain(|t| t.elapsed() < WINDOW);
        v.push(Instant::now());
    }

    /// Keeps the table bounded: forgets idle keys, then the one idle for longest.
    fn make_room(m: &mut HashMap<String, Vec<Instant>>, key: &str) {
        if m.len() < MAX_PENDING || m.contains_key(key) {
            return;
        }
        m.retain(|_, v| v.last().is_some_and(|t| t.elapsed() < WINDOW));
        if m.len() >= MAX_PENDING {
            if let Some(oldest) = m
                .iter()
                .min_by_key(|(_, v)| v.last().copied())
                .map(|(k, _)| k.clone())
            {
                m.remove(&oldest);
            }
        }
    }
}

const WINDOW: Duration = Duration::from_secs(60);

/// Who is calling, as far as the server can tell: the connection's address, or, when it comes
/// from a trusted reverse proxy, the last address in `X-Forwarded-For` that is not a proxy.
pub fn client_ip(state: &AppState, peer: Option<std::net::IpAddr>, headers: &HeaderMap) -> String {
    let trusted = &state.config.trusted_proxies;
    let Some(peer) = peer else {
        return "unknown".into();
    };
    if trusted.contains(&peer) {
        let forwarded = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .filter_map(|a| a.trim().parse::<std::net::IpAddr>().ok());
        if let Some(ip) = forwarded.rev().find(|a| !trusted.contains(a)) {
            return ip.to_string();
        }
    }
    peer.to_string()
}

/// Limits what an unknown caller can do: sign-in endpoints per address (they fetch the provider's
/// metadata and fill the pending-login tables).
pub async fn limit_sign_in(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let ip = request_ip(&state, &req);
    if !state.sign_in_limit.check(&ip) {
        return AppError::TooManyRequests.into_response();
    }
    next.run(req).await
}

/// Limits the failed calls to `/hooks` (an unknown token) per address; good calls are only
/// limited by their token.
pub async fn limit_hook_misses(
    axum::extract::State(state): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let ip = request_ip(&state, &req);
    if !state.hook_misses.allows(&ip) {
        return AppError::TooManyRequests.into_response();
    }
    let res = next.run(req).await;
    if matches!(
        res.status(),
        axum::http::StatusCode::NOT_FOUND | axum::http::StatusCode::UNAUTHORIZED
    ) {
        state.hook_misses.record(&ip);
    }
    res
}

fn request_ip(state: &AppState, req: &axum::extract::Request) -> String {
    let peer = req
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|c| c.0.ip());
    client_ip(state, peer, req.headers())
}

impl Db {
    pub async fn create_user_with_id(&self, id: &str, display_name: Option<&str>) -> Result<()> {
        sqlx::query("INSERT INTO app_user (id, display_name, created_at) VALUES ($1, $2, $3)")
            .bind(id)
            .bind(display_name.map(str::to_string))
            .bind(now())
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_store_drops_its_oldest_entry_not_everything() {
        let store: Ephemeral<u32> = Ephemeral::new(Duration::from_secs(600));
        for i in 0..=MAX_PENDING {
            store.put(i.to_string(), i as u32);
        }
        assert_eq!(crate::lock(&store.items).len(), MAX_PENDING);
        assert_eq!(store.take("0"), None, "the oldest was dropped");
        assert_eq!(store.take("1"), Some(1), "the others stay");
        assert_eq!(
            store.take(&MAX_PENDING.to_string()),
            Some(MAX_PENDING as u32)
        );
    }

    #[test]
    fn the_rate_limiter_stays_bounded_and_keeps_recent_callers() {
        let l = RateLimiter::new(2);
        for i in 0..=MAX_PENDING {
            assert!(l.check(&i.to_string()));
        }
        assert_eq!(crate::lock(&l.hits).len(), MAX_PENDING);
        // The last caller is still counted: two calls, then refused.
        let last = MAX_PENDING.to_string();
        assert!(l.check(&last));
        assert!(!l.check(&last));
        assert!(!l.allows(&last));
        assert!(l.allows("someone new"));
        l.record("r");
        l.record("r");
        assert!(!l.allows("r"));
    }
}
