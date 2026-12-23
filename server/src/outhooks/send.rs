//! Sending: the calls that are due, their signature, and the retries.

use super::{iso, text, tile_info};
use crate::AppState;
use anyhow::{anyhow, bail, Context, Result};
use base64::Engine as _;
use chrono::{Duration, Utc};
use hmac::{Hmac, KeyInit, Mac};
use rand::TryRng;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::Row as _;
use std::time::Instant;

/// Wait before each new try of a failed call: 1 min, 5 min, 30 min, 2 h, 12 h, 12 h.
/// After the last one (about a day later), the webhook is turned off.
pub const RETRY_SECS: [i64; 6] = [60, 300, 1800, 7200, 43_200, 43_200];

/// How long a call may take.
pub const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// Attempts kept in a webhook's history.
pub const HISTORY: i64 = 50;

/// How often the server looks for calls that are due.
pub const TICK: std::time::Duration = std::time::Duration::from_secs(10);

/// HTTP client of the webhooks: no redirects (a webhook answers where it is called). When the
/// server refuses the local network, names are resolved by the checked resolver, so the address
/// that was checked is the one that is called.
pub fn client(local_targets: bool) -> reqwest::Client {
    let b = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(concat!("LifeLog/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none());
    let b = if local_targets {
        b
    } else {
        b.dns_resolver(std::sync::Arc::new(crate::net::PublicResolver))
    };
    b.build().expect("HTTP client")
}

/// A new signing secret, Standard Webhooks style: `whsec_` and 24 random bytes in base64.
pub fn new_secret() -> String {
    let mut bytes = [0u8; 24];
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .expect("system random generator unavailable");
    format!(
        "whsec_{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// `webhook-signature` value: `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`.
pub fn sign(secret: &str, msg_id: &str, timestamp: i64, body: &str) -> Result<String> {
    let key = base64::engine::general_purpose::STANDARD
        .decode(secret.strip_prefix("whsec_").unwrap_or(secret))
        .context("unreadable signing secret")?;
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).map_err(|_| anyhow!("invalid HMAC key"))?;
    mac.update(format!("{msg_id}.{timestamp}.{body}").as_bytes());
    Ok(format!(
        "v1,{}",
        base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
    ))
}

/// What a webhook needs to be called.
#[derive(Debug, Clone)]
pub struct Target {
    pub id: String,
    pub url: String,
    pub format: String,
    pub lang: String,
    /// Signing secret, sealed with the server key (JSON format only).
    pub secret: Option<String>,
}

impl Target {
    fn of(r: &sqlx::any::AnyRow) -> Self {
        Self {
            id: r.get("hook_id"),
            url: r.get("url"),
            format: r.get("format"),
            lang: r.get("lang"),
            secret: r.get("secret"),
        }
    }
}

/// The outcome of one call.
#[derive(Debug, Clone, Serialize)]
pub struct Delivery {
    pub id: String,
    pub event: String,
    pub at: String,
    pub status: Option<i64>,
    pub duration_ms: Option<i64>,
    pub error: Option<String>,
    pub attempt: i64,
}

impl Delivery {
    pub fn ok(&self) -> bool {
        self.status.is_some_and(|s| (200..300).contains(&s))
    }
}

/// Refuses addresses of the local network when the server is set so
/// (`webhooks.local_targets = false`). The name is resolved at each call.
pub async fn check_target(state: &AppState, url: &str) -> Result<reqwest::Url> {
    let u = reqwest::Url::parse(url.trim()).map_err(|_| anyhow!("invalid address"))?;
    if !matches!(u.scheme(), "http" | "https") {
        bail!("the address must start with https:// or http://");
    }
    let host = u
        .host_str()
        .ok_or_else(|| anyhow!("invalid address"))?
        .to_string();
    if !state.config.webhooks_local_targets {
        let port = u.port_or_known_default().unwrap_or(443);
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let addrs = tokio::net::lookup_host((host, port))
            .await
            .map_err(|_| anyhow!("address not found"))?;
        for a in addrs {
            if !crate::net::public(a.ip()) {
                bail!("local address refused by the server configuration");
            }
        }
    }
    Ok(u)
}

/// The JSON a chat service gets (`discord`, otherwise Slack and Mattermost).
fn chat_body(format: &str, msg: &text::Message) -> Value {
    if format == "discord" {
        let content: String = msg.plain().chars().take(2000).collect();
        // No pings: a note never mentions @everyone.
        json!({ "content": content, "username": "LifeLog", "allowed_mentions": { "parse": [] } })
    } else {
        let text = msg
            .plain()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        json!({ "text": text })
    }
}

/// What a call carries, as readable text: shown before a webhook is saved.
pub fn preview(format: &str, lang: &str, body: &Value) -> String {
    let pretty = |v: &Value| serde_json::to_string_pretty(v).expect("JSON");
    match format {
        "discord" | "slack" => pretty(&chat_body(format, &text::message(body, lang))),
        "ntfy" => {
            let msg = text::message(body, lang);
            format!("Title: {}\n\n{}", msg.title, msg.lines.join("\n"))
        }
        _ => pretty(body),
    }
}

/// Builds the request for a body, in the webhook's format.
pub fn request(
    client: &reqwest::Client,
    url: reqwest::Url,
    format: &str,
    lang: &str,
    secret: Option<&str>,
    msg_id: &str,
    body: &Value,
) -> Result<reqwest::RequestBuilder> {
    let msg = text::message(body, lang);
    Ok(match format {
        "discord" | "slack" => client.post(url).json(&chat_body(format, &msg)),
        "ntfy" => {
            let mut url = url;
            url.query_pairs_mut().append_pair("title", &msg.title);
            client
                .post(url)
                .header(reqwest::header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(msg.lines.join("\n"))
        }
        _ => {
            let raw = body.to_string();
            let ts = Utc::now().timestamp();
            let mut req = client
                .post(url)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .header("webhook-id", msg_id)
                .header("webhook-timestamp", ts.to_string());
            if let Some(secret) = secret {
                req = req.header("webhook-signature", sign(secret, msg_id, ts, &raw)?);
            }
            req.body(raw)
        }
    })
}

/// Calls a webhook once. Never fails: a refusal or an error is the outcome.
pub async fn call(
    state: &AppState,
    t: &Target,
    msg_id: &str,
    body: &Value,
) -> (Option<i64>, Option<i64>, Option<String>) {
    let started = Instant::now();
    let prepared = async {
        let url = check_target(state, &t.url).await?;
        let secret = match (&t.secret, &state.secrets) {
            (Some(sealed), Some(sb)) => Some(sb.open(sealed)?),
            (Some(_), None) => bail!("unreadable server key"),
            (None, _) => None,
        };
        request(
            &state.hooks_http,
            url,
            &t.format,
            &t.lang,
            secret.as_deref(),
            msg_id,
            body,
        )
    }
    .await;
    let req = match prepared {
        Ok(r) => r,
        Err(e) => return (None, None, Some(format!("{e:#}"))),
    };
    match req.send().await {
        Ok(res) => (
            Some(res.status().as_u16() as i64),
            Some(started.elapsed().as_millis() as i64),
            None,
        ),
        Err(e) => {
            let why = if e.is_timeout() {
                "timed out"
            } else if e.is_connect() {
                "cannot connect"
            } else {
                "network error"
            };
            (None, None, Some(why.to_string()))
        }
    }
}

/// Records an attempt on the webhook: last call, and since when it fails.
async fn record(
    state: &AppState,
    hook_id: &str,
    at: &str,
    status: Option<i64>,
    ok: bool,
) -> Result<()> {
    let sql = if ok {
        "UPDATE out_hook SET last_attempt_at = $1, last_status = $2, failing_since = NULL WHERE id = $3"
    } else {
        "UPDATE out_hook SET last_attempt_at = $1, last_status = $2, failing_since = COALESCE(failing_since, $1) WHERE id = $3"
    };
    sqlx::query(sql)
        .bind(at)
        .bind(status)
        .bind(hook_id)
        .execute(&state.db.pool)
        .await?;
    // Keeps the latest attempts only.
    sqlx::query(
        "DELETE FROM out_delivery WHERE hook_id = $1 AND at IS NOT NULL AND id NOT IN (SELECT id FROM out_delivery WHERE hook_id = $1 AND at IS NOT NULL ORDER BY at DESC, id DESC LIMIT $2)",
    )
    .bind(hook_id)
    .bind(HISTORY)
    .execute(&state.db.pool)
    .await?;
    Ok(())
}

/// Sends the calls that are due. Returns how many were tried.
pub async fn send_due(state: &AppState) -> Result<usize> {
    let now = Utc::now();
    let due = sqlx::query(
        "SELECT d.id, d.hook_id, d.msg_id, d.event_id, d.event_type, d.payload, CAST(d.attempt AS BIGINT) AS attempt, h.url, h.format, h.lang, h.secret, CAST(h.enabled AS BIGINT) AS enabled FROM out_delivery d JOIN out_hook h ON h.id = d.hook_id WHERE d.at IS NULL AND d.next_at <= $1 ORDER BY d.next_at, d.id LIMIT 20",
    )
    .bind(iso(now))
    .fetch_all(&state.db.pool)
    .await?;
    let mut tried = 0;
    for r in &due {
        let id: String = r.get("id");
        if r.get::<i64, _>("enabled") == 0 {
            sqlx::query("DELETE FROM out_delivery WHERE id = $1")
                .bind(&id)
                .execute(&state.db.pool)
                .await?;
            continue;
        }
        let target = Target::of(r);
        let msg_id: String = r.get("msg_id");
        let attempt: i64 = r.get("attempt");
        let payload: Option<String> = r.get("payload");
        let body: Value = payload
            .as_deref()
            .and_then(|p| serde_json::from_str(p).ok())
            .unwrap_or(Value::Null);
        let (status, duration_ms, error) = call(state, &target, &msg_id, &body).await;
        tried += 1;
        let at = iso(Utc::now());
        let ok = status.is_some_and(|s| (200..300).contains(&s));
        // The attempt joins the history, without its content.
        sqlx::query(
            "UPDATE out_delivery SET at = $1, status = $2, duration_ms = $3, error = $4, payload = NULL, next_at = NULL WHERE id = $5",
        )
        .bind(&at)
        .bind(status)
        .bind(duration_ms)
        .bind(&error)
        .bind(&id)
        .execute(&state.db.pool)
        .await?;
        if !ok {
            match RETRY_SECS.get((attempt - 1) as usize) {
                Some(wait) => {
                    sqlx::query(
                        "INSERT INTO out_delivery (id, hook_id, msg_id, event_id, event_type, payload, attempt, next_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
                    )
                    .bind(uuid::Uuid::now_v7().to_string())
                    .bind(&target.id)
                    .bind(&msg_id)
                    .bind(r.get::<Option<String>, _>("event_id"))
                    .bind(r.get::<String, _>("event_type"))
                    .bind(&payload)
                    .bind(attempt + 1)
                    .bind(iso(Utc::now() + Duration::seconds(*wait)))
                    .execute(&state.db.pool)
                    .await?;
                }
                None => {
                    tracing::warn!(
                        "outgoing webhook {} turned off after a day of failures",
                        target.id
                    );
                    sqlx::query("UPDATE out_hook SET enabled = 0 WHERE id = $1")
                        .bind(&target.id)
                        .execute(&state.db.pool)
                        .await?;
                    sqlx::query("DELETE FROM out_delivery WHERE hook_id = $1 AND at IS NULL")
                        .bind(&target.id)
                        .execute(&state.db.pool)
                        .await?;
                }
            }
        }
        record(state, &target.id, &at, status, ok).await?;
    }
    Ok(tried)
}

/// Background task: sends what is due, every [`TICK`].
pub async fn run(state: AppState) {
    loop {
        if let Err(e) = send_due(&state).await {
            tracing::warn!("outgoing webhooks: {e:#}");
        }
        tokio::time::sleep(TICK).await;
    }
}

/// Sends a sample call now (« Test » button) and keeps it in the history.
pub async fn test(state: &AppState, user_id: &str, hook_id: &str) -> Result<Option<Delivery>> {
    let Some(r) = sqlx::query(
        "SELECT id AS hook_id, tile_id, url, format, lang, secret FROM out_hook WHERE id = $1 AND user_id = $2",
    )
    .bind(hook_id)
    .bind(user_id)
    .fetch_optional(&state.db.pool)
    .await?
    else {
        return Ok(None);
    };
    let target = Target::of(&r);
    let tile_id: String = r.get("tile_id");
    let Some(tile) = tile_info(&mut *state.db.pool.acquire().await?, user_id, &tile_id).await?
    else {
        return Ok(None);
    };
    let now = Utc::now();
    let offset = {
        use chrono::Offset as _;
        use chrono::TimeZone as _;
        state
            .config
            .timezone
            .offset_from_utc_datetime(&now.naive_utc())
            .fix()
            .local_minus_utc() as i64
            / 60
    };
    let body = text::test_body(&tile, now, offset);
    let msg_id = format!("msg_{}", uuid::Uuid::now_v7().simple());
    let (status, duration_ms, error) = call(state, &target, &msg_id, &body).await;
    let d = Delivery {
        id: uuid::Uuid::now_v7().to_string(),
        event: "test".into(),
        at: iso(Utc::now()),
        status,
        duration_ms,
        error,
        attempt: 1,
    };
    sqlx::query(
        "INSERT INTO out_delivery (id, hook_id, msg_id, event_type, attempt, at, status, duration_ms, error) VALUES ($1, $2, $3, 'test', 1, $4, $5, $6, $7)",
    )
    .bind(&d.id)
    .bind(hook_id)
    .bind(&msg_id)
    .bind(&d.at)
    .bind(d.status)
    .bind(d.duration_ms)
    .bind(&d.error)
    .execute(&state.db.pool)
    .await?;
    record(state, hook_id, &d.at, d.status, d.ok()).await?;
    Ok(Some(d))
}

/// The latest attempts of a webhook, newest first.
pub async fn history(state: &AppState, hook_id: &str, limit: i64) -> Result<Vec<Delivery>> {
    Ok(sqlx::query(
        "SELECT id, event_type, at, CAST(status AS BIGINT) AS status, CAST(duration_ms AS BIGINT) AS duration_ms, error, CAST(attempt AS BIGINT) AS attempt FROM out_delivery WHERE hook_id = $1 AND at IS NOT NULL ORDER BY at DESC, id DESC LIMIT $2",
    )
    .bind(hook_id)
    .bind(limit)
    .fetch_all(&state.db.pool)
    .await?
    .iter()
    .map(|r| Delivery {
        id: r.get("id"),
        event: r.get("event_type"),
        at: r.get("at"),
        status: r.get("status"),
        duration_ms: r.get("duration_ms"),
        error: r.get("error"),
        attempt: r.get("attempt"),
    })
    .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_matches_the_standard_webhooks_example() {
        // Example from the Standard Webhooks specification.
        let sig = sign(
            "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
            "msg_p5jXN8AQM9LWM0D4loKWxJek",
            1614265330,
            r#"{"test": 2432232314}"#,
        )
        .unwrap();
        assert_eq!(sig, "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
    }

    #[test]
    fn secrets_are_new_each_time() {
        let a = new_secret();
        assert!(a.starts_with("whsec_"));
        assert_ne!(a, new_secret());
        assert!(sign(&a, "m", 1, "{}").is_ok());
        assert!(sign("whsec_***", "m", 1, "{}").is_err());
    }
}
