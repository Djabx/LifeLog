//! Helpers shared by the integration tests: app states on each database, an HTTP client with a
//! session cookie, and rows as the app sends them.
#![allow(dead_code)]

pub mod contract;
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
    if std::env::var("LIFELOG_TEST_PG").is_ok() {
        urls.push(fresh_pg().await);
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

/// Puts a tile in the trash as soon as an event is written to it: what a merge on a device does in the
/// middle of an import, always at the same moment.
pub async fn trash_tile_at_first_event(state: &AppState, url: &str, tile: &str) {
    let set =
        format!("UPDATE tile SET deleted_at = '2026-12-26T10:00:00.000Z' WHERE id = '{tile}';");
    let sql = if url.starts_with("sqlite") {
        format!(
            "CREATE TRIGGER gone AFTER INSERT ON event WHEN NEW.tile_id = '{tile}' BEGIN {set} END"
        )
    } else {
        format!(
            "CREATE FUNCTION gone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN {set} RETURN NEW; END $$; \
             CREATE TRIGGER gone AFTER INSERT ON event FOR EACH ROW WHEN (NEW.tile_id = '{tile}') EXECUTE FUNCTION gone()"
        )
    };
    sqlx::raw_sql(sqlx::AssertSqlSafe(sql))
        .execute(&state.db.pool)
        .await
        .unwrap();
}

/// A new, empty PostgreSQL database on the server of `LIFELOG_TEST_PG`, so that tests running
/// at the same time never see each other's rows (as with their own SQLite file). They are named
/// `lifelog_t_…`; CI drops the server, locally drop them when you like.
pub async fn fresh_pg() -> String {
    use sqlx::Executor;
    let base = std::env::var("LIFELOG_TEST_PG").expect("LIFELOG_TEST_PG");
    sqlx::any::install_default_drivers();
    let name = format!("lifelog_t_{}", uuid::Uuid::new_v4().simple());
    let admin = sqlx::AnyPool::connect(&base)
        .await
        .expect("LIFELOG_TEST_PG");
    admin
        .execute(sqlx::AssertSqlSafe(format!("CREATE DATABASE {name}")))
        .await
        .expect("CREATE DATABASE (the test role needs CREATEDB)");
    admin.close().await;
    let (head, tail) = match base.split_once('?') {
        Some((h, t)) => (h, format!("?{t}")),
        None => (base.as_str(), String::new()),
    };
    let root = head.rsplit_once('/').map(|(r, _)| r).unwrap_or(head);
    format!("{root}/{name}{tail}")
}

/// One state on the database the tests run on: SQLite, or PostgreSQL with `LIFELOG_TEST_DB=pg`.
pub fn on_pg() -> bool {
    std::env::var("LIFELOG_TEST_DB").as_deref() == Ok("pg")
}

pub struct Client {
    pub app: axum::Router,
    pub cookie: Option<String>,
}

/// One SQLite state, with the configuration changed by `edit`.
pub async fn state_with(edit: impl FnOnce(&mut FileConfig)) -> AppState {
    state_with_http(edit, lifelog_server::net::client()).await
}

/// The same, reading calendars with `http`.
pub async fn state_with_http(
    edit: impl FnOnce(&mut FileConfig),
    http: reqwest::Client,
) -> AppState {
    let dir = tempfile::tempdir().unwrap().keep();
    let url = if std::env::var("LIFELOG_TEST_DB").as_deref() == Ok("pg") {
        fresh_pg().await
    } else {
        format!("sqlite://{}/t.db?mode=rwc", dir.display())
    };
    let mut file = FileConfig {
        database_url: Some(url),
        public_url: Some("https://lifelog.example.org".into()),
        // Next to the SQLite file by default; a PostgreSQL URL has no folder, so name one.
        attachments: lifelog_server::config::AttachmentsConfig {
            dir: Some(dir.join("attachments")),
            max_per_user: None,
        },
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
        for c in headers.get_all("set-cookie") {
            let pair = c.to_str().unwrap().split(';').next().unwrap();
            let Some((name, value)) = pair.split_once('=') else {
                continue;
            };
            let mut jar: Vec<(String, String)> = self
                .cookie
                .iter()
                .flat_map(|h| h.split("; "))
                .filter_map(|p| p.split_once('='))
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .filter(|(k, _)| k != name)
                .collect();
            if !value.is_empty() {
                jar.push((name.to_string(), value.to_string()));
            }
            self.cookie = (!jar.is_empty()).then(|| {
                jar.iter()
                    .map(|(k, v)| format!("{k}={v}"))
                    .collect::<Vec<_>>()
                    .join("; ")
            });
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

pub fn tile(id: &str, name: &str, hlc: &str) -> Value {
    json!({
        "id": id, "name": name, "icon": "🏃", "color": null, "polarity": "good", "display_mode": "frequency",
        "goal_kind": "min", "goal_count": 3, "goal_period": "week", "sort_order": 0, "archived_at": null,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": hlc, "deleted_at": null, "device_id": "dev1"
    })
}

pub fn field(id: &str, tile_id: &str, name: &str, unit: &str) -> Value {
    json!({
        "id": id, "tile_id": tile_id, "name": name, "unit": unit, "sort_order": 0,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": "1795600000000-0000-dev1", "deleted_at": null, "device_id": "dev1"
    })
}

pub fn event(id: &str, tile_id: &str, hlc: &str) -> Value {
    json!({
        "id": id, "tile_id": tile_id, "occurred_at": "2026-11-25T08:30:00.000Z", "tz_offset": 60,
        "measures": null, "note": "test", "created_at": "2026-11-25T08:30:00.000Z", "updated_at": hlc,
        "deleted_at": null, "device_id": "dev1"
    })
}
