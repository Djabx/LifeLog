//! Helpers shared by the integration tests: app states on each database, an HTTP client with a
//! session cookie, and rows as the app sends them.
#![allow(dead_code)]

pub mod https;
pub mod oidc;
pub mod passkey;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use lifelog_server::config::{Config, FileConfig};
use lifelog_server::{router, AppState};
use serde_json::{json, Value};
use tower::ServiceExt;

pub async fn backends() -> Vec<(String, AppState)> {
    let mut out = Vec::new();
    let dir = tempfile::tempdir().unwrap().keep();
    let mut urls = vec![format!("sqlite://{}/t.db?mode=rwc", dir.display())];
    if let Ok(pg) = std::env::var("LIFELOG_TEST_PG") {
        urls.push(pg);
    }
    for url in urls {
        let file = FileConfig {
            database_url: Some(url.clone()),
            public_url: Some("https://lifelog.example.org".into()),
            attachments: lifelog_server::config::AttachmentsConfig {
                dir: Some(tempfile::tempdir().unwrap().keep()),
                max_per_user: None,
            },
            ..Default::default()
        };
        let state = AppState::new(Config::from_parts(file).unwrap())
            .await
            .unwrap();
        out.push((url, state));
    }
    out
}

pub struct Client {
    pub app: axum::Router,
    pub cookie: Option<String>,
}

/// One SQLite state, with the configuration changed by `edit`.
pub async fn state_with(edit: impl FnOnce(&mut FileConfig)) -> AppState {
    state_with_http(edit, lifelog_server::calendar::fetch::client()).await
}

/// The same, reading calendars with `http`.
pub async fn state_with_http(
    edit: impl FnOnce(&mut FileConfig),
    http: reqwest::Client,
) -> AppState {
    let dir = tempfile::tempdir().unwrap().keep();
    let mut file = FileConfig {
        database_url: Some(format!("sqlite://{}/t.db?mode=rwc", dir.display())),
        public_url: Some("https://lifelog.example.org".into()),
        ..Default::default()
    };
    edit(&mut file);
    AppState::with_http(Config::from_parts(file).unwrap(), http)
        .await
        .unwrap()
}

/// A response, with its headers.
pub struct Res {
    pub status: StatusCode,
    pub json: Value,
    pub headers: axum::http::HeaderMap,
}

impl Res {
    pub fn location(&self) -> &str {
        self.headers.get("location").unwrap().to_str().unwrap()
    }
}

impl Client {
    /// Signed out.
    pub fn anonymous(state: &AppState) -> Client {
        Client {
            app: router(state.clone()),
            cookie: None,
        }
    }

    /// Sends a request and keeps the session cookie the server sets, as a browser does.
    pub async fn send(&mut self, method: &str, uri: &str, body: Option<Value>) -> Res {
        let mut b = Request::builder().method(method).uri(uri);
        if let Some(c) = &self.cookie {
            b = b.header("cookie", c);
        }
        let req = match body {
            Some(v) => b
                .header("content-type", "application/json")
                .body(Body::from(v.to_string()))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        if let Some(c) = headers.get("set-cookie").and_then(|v| v.to_str().ok()) {
            let pair = c.split(';').next().unwrap().to_string();
            self.cookie = pair
                .split_once('=')
                .filter(|(_, v)| !v.is_empty())
                .map(|_| pair.clone());
        }
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Res {
            status,
            json,
            headers,
        }
    }

    /// A request with a raw body (a file) and extra headers.
    pub async fn raw(
        &self,
        method: &str,
        uri: &str,
        body: Vec<u8>,
        headers: &[(&str, &str)],
    ) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let mut b = Request::builder().method(method).uri(uri);
        if let Some(c) = &self.cookie {
            b = b.header("cookie", c);
        }
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        let res = self
            .app
            .clone()
            .oneshot(b.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        (status, headers, bytes)
    }

    pub async fn req(
        &self,
        method: &str,
        uri: &str,
        body: Option<Value>,
        auth: Option<&str>,
    ) -> (StatusCode, Value, Vec<u8>) {
        let mut b = Request::builder().method(method).uri(uri);
        if let Some(c) = &self.cookie {
            b = b.header("cookie", c);
        }
        if let Some(a) = auth {
            b = b.header("authorization", format!("Bearer {a}"));
        }
        let req = match body {
            Some(v) => b
                .header("content-type", "application/json")
                .body(Body::from(v.to_string()))
                .unwrap(),
            None => b.body(Body::empty()).unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
        let v = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, v, bytes)
    }
}

pub async fn login(state: &AppState) -> Client {
    let user = state.db.create_user(Some("Alex")).await.unwrap();
    let token = state.db.create_session(&user.id).await.unwrap();
    Client {
        app: router(state.clone()),
        cookie: Some(format!("lifelog_session={token}")),
    }
}

pub fn tracker(id: &str, name: &str, hlc: &str) -> Value {
    json!({
        "id": id, "name": name, "icon": "🏃", "color": null, "polarity": "good", "display_mode": "frequency",
        "goal_kind": "min", "goal_count": 3, "goal_period": "week", "sort_order": 0, "archived_at": null,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": hlc, "deleted_at": null, "device_id": "dev1"
    })
}

pub fn field(id: &str, tracker_id: &str, name: &str, unit: &str) -> Value {
    json!({
        "id": id, "tracker_id": tracker_id, "name": name, "unit": unit, "sort_order": 0,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": "1795600000000-0000-dev1", "deleted_at": null, "device_id": "dev1"
    })
}

pub fn event(id: &str, tracker_id: &str, hlc: &str) -> Value {
    json!({
        "id": id, "tracker_id": tracker_id, "occurred_at": "2026-11-25T08:30:00.000Z", "tz_offset": 60,
        "measures": null, "note": "test", "created_at": "2026-11-25T08:30:00.000Z", "updated_at": hlc,
        "deleted_at": null, "device_id": "dev1"
    })
}
