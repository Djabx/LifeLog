//! Outgoing webhooks: settings, what a change of an entry sends, signature, formats, retries.

mod common;

use axum::http::StatusCode;
use common::*;
use lifelog_server::outhooks::send;
use lifelog_server::AppState;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};

/// The PostgreSQL test database is shared, and the sender takes every due call: the tests
/// of this file run one at a time, each on empty webhook tables.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn reset(state: &AppState) {
    for t in ["out_delivery", "out_hook"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {t}")))
            .execute(&state.db.pool)
            .await
            .unwrap();
    }
}

/// A call the receiver got.
#[derive(Debug, Clone)]
struct Got {
    uri: String,
    headers: axum::http::HeaderMap,
    body: String,
}

impl Got {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
    fn header(&self, h: &str) -> &str {
        self.headers
            .get(h)
            .map(|v| v.to_str().unwrap())
            .unwrap_or("")
    }
}

/// A local HTTP server that records the calls and answers with `status`.
struct Receiver {
    url: String,
    got: Arc<Mutex<Vec<Got>>>,
    status: Arc<AtomicU16>,
}

impl Receiver {
    async fn start() -> Self {
        let got = Arc::new(Mutex::new(Vec::new()));
        let status = Arc::new(AtomicU16::new(200));
        let (g, s) = (got.clone(), status.clone());
        let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
            let (g, s) = (g.clone(), s.clone());
            async move {
                let (parts, body) = req.into_parts();
                let bytes = axum::body::to_bytes(body, 1 << 20).await.unwrap();
                g.lock().unwrap().push(Got {
                    uri: parts.uri.to_string(),
                    headers: parts.headers,
                    body: String::from_utf8_lossy(&bytes).into_owned(),
                });
                StatusCode::from_u16(s.load(Ordering::SeqCst)).unwrap()
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            url: format!("http://{addr}/hook"),
            got,
            status,
        }
    }
    fn take(&self) -> Vec<Got> {
        std::mem::take(&mut *self.got.lock().unwrap())
    }
}

/// A hybrid clock value `ago_ms` before now.
fn hlc(ago_ms: i64, n: u32) -> String {
    format!(
        "{:013}-{n:04}-dev1",
        chrono::Utc::now().timestamp_millis() - ago_ms
    )
}

fn span_tile(id: &str, name: &str) -> Value {
    let mut t = tile(id, name, &hlc(60_000, 0));
    t["span"] = json!(1);
    t["icon"] = json!("😴");
    t
}

/// An event changed just now.
fn entry(id: &str, tile_id: &str, n: u32) -> Value {
    let mut e = event(id, tile_id, &hlc(1_000, n));
    e["note"] = json!("Au parc");
    e
}

async fn push(c: &Client, changes: Value) {
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": changes })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn create(c: &Client, body: Value) -> Value {
    let (s, v, _) = c.req("POST", "/api/v1/outhooks", Some(body), None).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v
}

/// Makes every pending call due now, then sends them.
async fn flush(state: &AppState) -> usize {
    sqlx::query("UPDATE out_delivery SET next_at = '2000-01-01T00:00:00.000Z' WHERE at IS NULL")
        .execute(&state.db.pool)
        .await
        .unwrap();
    send::send_due(state).await.unwrap()
}

async fn pending(state: &AppState) -> i64 {
    sqlx::query_scalar("SELECT CAST(COUNT(*) AS BIGINT) FROM out_delivery WHERE at IS NULL")
        .fetch_one(&state.db.pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn settings_are_checked_and_private() {
    let _serial = SERIAL.lock().await;
    for (url, state) in backends().await {
        reset(&state).await;
        let c = login(&state).await;
        push(
            &c,
            json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
        )
        .await;
        let ok = json!({ "tile_id": "t1", "name": "n8n", "url": "https://n8n.example.org/webhook/x", "format": "json", "events": ["event.created"] });

        for (field, value) in [
            ("tile_id", json!("nope")),
            ("url", json!("ftp://example.org")),
            ("url", json!("pas une adresse")),
            ("format", json!("matrix")),
            ("events", json!([])),
            ("events", json!(["entry.exploded"])),
            ("name", json!("   ")),
        ] {
            let mut b = ok.clone();
            b[field] = value;
            let (s, v, _) = c.req("POST", "/api/v1/outhooks", Some(b), None).await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{url} {field} {v}");
        }

        let v = create(&c, ok.clone()).await;
        let id = v["hook"]["id"].as_str().unwrap().to_string();
        assert!(v["secret"].as_str().unwrap().starts_with("whsec_"), "{url}");
        assert_eq!(v["hook"]["enabled"], true);
        assert_eq!(v["hook"]["lang"], "fr");
        assert!(v["hook"].get("secret").is_none());
        // Chat formats are not signed.
        let mut discord = ok.clone();
        discord["format"] = json!("discord");
        assert!(create(&c, discord).await["secret"].is_null());

        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"].as_array().unwrap().len(), 2, "{url}");

        // Edit: what is given changes, the rest stays.
        let (s, v, _) = c
            .req("PATCH", &format!("/api/v1/outhooks/{id}"), Some(json!({ "name": "Tableau", "events": ["event.updated", "event.created", "event.created"], "include_note": true, "lang": "en" })), None)
            .await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["hook"]["name"], "Tableau");
        assert_eq!(
            v["hook"]["events"],
            json!(["event.created", "event.updated"])
        );
        assert_eq!(v["hook"]["include_note"], true);
        assert_eq!(v["hook"]["lang"], "en");
        assert_eq!(v["hook"]["url"], "https://n8n.example.org/webhook/x");
        assert!(v["secret"].is_null(), "keeps its secret");
        let (s, _, _) = c
            .req(
                "PATCH",
                &format!("/api/v1/outhooks/{id}"),
                Some(json!({ "format": "irc" })),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);

        // Nobody else sees or touches it.
        let other = login(&state).await;
        let (_, v, _) = other.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"], json!([]));
        for (m, path) in [
            ("PATCH", format!("/api/v1/outhooks/{id}")),
            ("DELETE", format!("/api/v1/outhooks/{id}")),
            ("POST", format!("/api/v1/outhooks/{id}/test")),
            ("GET", format!("/api/v1/outhooks/{id}/deliveries")),
        ] {
            let body = (m == "PATCH").then(|| json!({ "name": "x" }));
            assert_eq!(
                other.req(m, &path, body, None).await.0,
                StatusCode::NOT_FOUND,
                "{url} {m} {path}"
            );
        }
        assert_eq!(
            Client::anonymous(&state)
                .req("GET", "/api/v1/outhooks", None, None)
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );

        let (s, _, _) = c
            .req("DELETE", &format!("/api/v1/outhooks/{id}"), None, None)
            .await;
        assert_eq!(s, StatusCode::NO_CONTENT);
        let (s, _, _) = c
            .req("DELETE", &format!("/api/v1/outhooks/{id}"), None, None)
            .await;
        assert_eq!(s, StatusCode::NOT_FOUND);

        // Ten at most per tile.
        for _ in 0..9 {
            create(&c, ok.clone()).await;
        }
        let (s, _, _) = c
            .req("POST", "/api/v1/outhooks", Some(ok.clone()), None)
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
    }
}

#[tokio::test]
async fn a_new_entry_sends_a_signed_json() {
    let _serial = SERIAL.lock().await;
    for (url, state) in backends().await {
        reset(&state).await;
        let rx = Receiver::start().await;
        let c = login(&state).await;
        push(
            &c,
            json!({
                "tile": [tile("t1", "Course", &hlc(60_000, 0))],
                "tile_field": [field("f1", "t1", "Distance", "km")],
            }),
        )
        .await;
        let v = create(&c, json!({ "tile_id": "t1", "name": "n8n", "url": rx.url, "events": ["event.created", "event.deleted"] })).await;
        let secret = v["secret"].as_str().unwrap().to_string();
        let hook_id = v["hook"]["id"].as_str().unwrap().to_string();

        let mut e = entry("e1", "t1", 1);
        e["measures"] = json!("{\"f1\":5.2}");
        push(&c, json!({ "event": [e.clone()] })).await;
        assert_eq!(pending(&state).await, 1, "{url}");
        assert_eq!(send::send_due(&state).await.unwrap(), 1);
        let got = rx.take();
        assert_eq!(got.len(), 1, "{url}");
        let g = &got[0];
        assert_eq!(g.uri, "/hook");
        assert_eq!(g.header("content-type"), "application/json");
        let body = g.json();
        assert_eq!(body["type"], "event.created");
        assert_eq!(body["data"]["tile"]["name"], "Course");
        assert_eq!(body["data"]["event"]["id"], "e1");
        assert_eq!(
            body["data"]["event"]["measures"],
            json!([{ "name": "Distance", "unit": "km", "value": 5.2 }])
        );
        assert!(
            body["data"]["event"].get("note").is_none(),
            "no note unless asked"
        );
        let ts: i64 = g.header("webhook-timestamp").parse().unwrap();
        assert_eq!(
            g.header("webhook-signature"),
            send::sign(&secret, g.header("webhook-id"), ts, &g.body).unwrap(),
            "{url}"
        );
        // Sent: nothing of the content stays in the database.
        let payloads: i64 = sqlx::query_scalar(
            "SELECT CAST(COUNT(*) AS BIGINT) FROM out_delivery WHERE payload IS NOT NULL",
        )
        .fetch_one(&state.db.pool)
        .await
        .unwrap();
        assert_eq!(payloads, 0);
        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"][0]["last_status"], 200, "{url}");
        assert!(v["hooks"][0]["failing_since"].is_null());
        let (_, v, _) = c
            .req(
                "GET",
                &format!("/api/v1/outhooks/{hook_id}/deliveries"),
                None,
                None,
            )
            .await;
        assert_eq!(v["deliveries"][0]["event"], "event.created");
        assert_eq!(v["deliveries"][0]["status"], 200);

        // The same row from another device: already there, nothing more.
        push(&c, json!({ "event": [e.clone()] })).await;
        assert_eq!(pending(&state).await, 0, "{url}");
        // An edit: not asked for.
        let mut edited = e.clone();
        edited["updated_at"] = json!(hlc(500, 2));
        edited["note"] = json!("Au bois");
        push(&c, json!({ "event": [edited.clone()] })).await;
        assert_eq!(pending(&state).await, 0, "{url}");
        // To the trash: event.deleted, without the content.
        let mut trashed = edited.clone();
        trashed["updated_at"] = json!(hlc(400, 3));
        trashed["deleted_at"] = json!("2026-11-30T20:00:00.000Z");
        push(&c, json!({ "event": [trashed] })).await;
        assert_eq!(flush(&state).await, 1);
        let body = rx.take()[0].json();
        assert_eq!(body["type"], "event.deleted", "{url}");
        assert!(body["data"]["event"].get("measures").is_none());

        // Old changes (a device syncing for the first time) and imports call nothing.
        let mut old = entry("e-old", "t1", 0);
        old["updated_at"] = json!(hlc(30 * 86_400_000, 0));
        push(&c, json!({ "event": [old] })).await;
        assert_eq!(pending(&state).await, 0, "{url}");
        let (s, _, export) = c.req("GET", "/api/v1/export?format=json", None, None).await;
        assert_eq!(s, StatusCode::OK);
        let d = login(&state).await;
        push(
            &d,
            json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
        )
        .await;
        create(&d, json!({ "tile_id": "t1", "name": "x", "url": rx.url })).await;
        let export: Value = serde_json::from_slice(&export).unwrap();
        let (s, v, _) = d.req("POST", "/api/v1/import", Some(export), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert!(v["summary"]["inserted"].as_u64().unwrap() > 0);
        assert_eq!(pending(&state).await, 0, "{url}");
    }
}

#[tokio::test]
async fn the_note_goes_only_when_asked() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|_| {}).await;
    let rx = Receiver::start().await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    create(
        &c,
        json!({ "tile_id": "t1", "name": "x", "url": rx.url, "include_note": true }),
    )
    .await;
    push(&c, json!({ "event": [entry("e1", "t1", 1)] })).await;
    send::send_due(&state).await.unwrap();
    assert_eq!(rx.take()[0].json()["data"]["event"]["note"], "Au parc");
}

#[tokio::test]
async fn periods_send_their_start_and_end() {
    let _serial = SERIAL.lock().await;
    for (url, state) in backends().await {
        reset(&state).await;
        let rx = Receiver::start().await;
        let c = login(&state).await;
        push(&c, json!({ "tile": [span_tile("s1", "Sommeil")] })).await;
        create(&c, json!({ "tile_id": "s1", "name": "ntfy", "url": format!("{}?x=1", rx.url), "format": "ntfy", "events": ["span.started", "span.stopped"] })).await;

        let mut e = entry("p1", "s1", 1);
        e["occurred_at"] = json!("2026-11-29T22:30:00.000Z");
        push(&c, json!({ "event": [e.clone()] })).await;
        send::send_due(&state).await.unwrap();
        let mut ended = e.clone();
        ended["ended_at"] = json!("2026-11-30T06:15:00.000Z");
        ended["updated_at"] = json!(hlc(500, 2));
        push(&c, json!({ "event": [ended] })).await;
        send::send_due(&state).await.unwrap();

        let got = rx.take();
        assert_eq!(got.len(), 2, "{url}");
        // ntfy: the tile as title, readable lines as body.
        assert!(got[0].uri.starts_with("/hook?x=1&title="), "{}", got[0].uri);
        assert!(got[0].uri.contains("Sommeil"));
        assert_eq!(got[0].header("content-type"), "text/plain; charset=utf-8");
        assert_eq!(got[0].body, "début · 29/11 23:30");
        assert_eq!(
            got[1].body, "fin · 29/11 23:30 → 30/11 07:15 (7 h 45)",
            "{url}"
        );
    }
}

#[tokio::test]
async fn chat_formats_send_a_readable_message() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|_| {}).await;
    let rx = Receiver::start().await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    create(&c, json!({ "tile_id": "t1", "name": "d", "url": rx.url, "format": "discord", "include_note": true })).await;
    create(&c, json!({ "tile_id": "t1", "name": "s", "url": rx.url, "format": "slack", "include_note": true, "lang": "en" })).await;
    let mut e = entry("e1", "t1", 1);
    e["note"] = json!("@everyone <b>");
    push(&c, json!({ "event": [e] })).await;
    assert_eq!(send::send_due(&state).await.unwrap(), 2);
    let got = rx.take();
    let discord = got
        .iter()
        .map(Got::json)
        .find(|b| b.get("content").is_some())
        .unwrap();
    assert_eq!(
        discord["content"],
        "🏃 Course · nouvel événement · 25/11 09:30\n📝 @everyone <b>"
    );
    assert_eq!(discord["allowed_mentions"], json!({ "parse": [] }));
    assert_eq!(discord["username"], "LifeLog");
    let slack = got
        .iter()
        .map(Got::json)
        .find(|b| b.get("text").is_some())
        .unwrap();
    assert_eq!(
        slack["text"],
        "🏃 Course · new event · 25/11 09:30\n📝 @everyone &lt;b&gt;"
    );
}

#[tokio::test]
async fn failures_are_retried_then_the_webhook_turns_off() {
    let _serial = SERIAL.lock().await;
    for (url, state) in backends().await {
        reset(&state).await;
        let rx = Receiver::start().await;
        rx.status.store(502, Ordering::SeqCst);
        let c = login(&state).await;
        push(
            &c,
            json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
        )
        .await;
        let v = create(&c, json!({ "tile_id": "t1", "name": "n8n", "url": rx.url })).await;
        let id = v["hook"]["id"].as_str().unwrap().to_string();
        push(&c, json!({ "event": [entry("e1", "t1", 1)] })).await;

        assert_eq!(send::send_due(&state).await.unwrap(), 1);
        // Not due yet: the next try waits a minute.
        assert_eq!(send::send_due(&state).await.unwrap(), 0, "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        let h = &v["hooks"][0];
        assert_eq!(h["last_status"], 502);
        assert!(h["failing_since"].is_string(), "{url} {h}");
        assert!(h["next_retry_at"].is_string(), "{url} {h}");
        assert_eq!(h["enabled"], true);

        // Six more tries, then it gives up.
        for _ in 0..send::RETRY_SECS.len() {
            assert_eq!(flush(&state).await, 1, "{url}");
        }
        let got = rx.take();
        assert_eq!(got.len(), 7);
        // The same message id on every try, so the receiver can tell repeats apart.
        assert!(got
            .iter()
            .all(|g| g.header("webhook-id") == got[0].header("webhook-id")));
        assert_eq!(pending(&state).await, 0);
        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"][0]["enabled"], false, "{url}");
        assert!(v["hooks"][0]["failing_since"].is_string());
        let (_, v, _) = c
            .req(
                "GET",
                &format!("/api/v1/outhooks/{id}/deliveries"),
                None,
                None,
            )
            .await;
        assert_eq!(v["deliveries"][0]["attempt"], 7);
        assert_eq!(v["deliveries"][0]["status"], 502);

        // Off: new entries are not queued.
        push(&c, json!({ "event": [entry("e2", "t1", 2)] })).await;
        assert_eq!(pending(&state).await, 0, "{url}");
        // Back on: it starts afresh.
        rx.status.store(204, Ordering::SeqCst);
        let (_, v, _) = c
            .req(
                "PATCH",
                &format!("/api/v1/outhooks/{id}"),
                Some(json!({ "enabled": true })),
                None,
            )
            .await;
        assert_eq!(v["hook"]["enabled"], true);
        assert!(v["hook"]["failing_since"].is_null(), "{url}");
        push(&c, json!({ "event": [entry("e3", "t1", 3)] })).await;
        assert_eq!(send::send_due(&state).await.unwrap(), 1);
        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"][0]["last_status"], 204);
    }
}

#[tokio::test]
async fn pausing_drops_what_was_waiting() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|_| {}).await;
    let rx = Receiver::start().await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    let id = create(&c, json!({ "tile_id": "t1", "name": "x", "url": rx.url })).await["hook"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    push(&c, json!({ "event": [entry("e1", "t1", 1)] })).await;
    assert_eq!(pending(&state).await, 1);
    let (_, v, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/outhooks/{id}"),
            Some(json!({ "enabled": false })),
            None,
        )
        .await;
    assert_eq!(v["hook"]["enabled"], false);
    assert_eq!(pending(&state).await, 0);
    // A pending call of a webhook turned off meanwhile is dropped, not sent.
    sqlx::query("UPDATE out_hook SET enabled = 1")
        .execute(&state.db.pool)
        .await
        .unwrap();
    push(&c, json!({ "event": [entry("e2", "t1", 2)] })).await;
    sqlx::query("UPDATE out_hook SET enabled = 0")
        .execute(&state.db.pool)
        .await
        .unwrap();
    assert_eq!(flush(&state).await, 0);
    assert_eq!(pending(&state).await, 0);
    assert!(rx.take().is_empty());
}

#[tokio::test]
async fn erasing_for_good_leaves_nothing_behind() {
    let _serial = SERIAL.lock().await;
    for (url, state) in backends().await {
        reset(&state).await;
        let rx = Receiver::start().await;
        let c = login(&state).await;
        push(&c, json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0)), tile("t2", "Café", &hlc(60_000, 0))] })).await;
        create(&c, json!({ "tile_id": "t1", "name": "x", "url": rx.url, "events": ["event.created", "event.deleted"], "include_note": true })).await;
        create(&c, json!({ "tile_id": "t2", "name": "y", "url": rx.url })).await;
        push(
            &c,
            json!({ "event": [entry("e1", "t1", 1), entry("e2", "t2", 1)] }),
        )
        .await;
        assert_eq!(pending(&state).await, 2, "{url}");

        // e1 erased for good while its call waits: the call goes, and « deleted » is sent instead.
        push(&c, json!({ "purge": [{ "id": "e1", "tbl": "event", "updated_at": hlc(100, 5), "device_id": "dev1" }] })).await;
        let events: Vec<String> = sqlx::query_scalar(
            "SELECT event_type FROM out_delivery WHERE at IS NULL ORDER BY event_type",
        )
        .fetch_all(&state.db.pool)
        .await
        .unwrap();
        assert_eq!(events, vec!["event.created", "event.deleted"], "{url}");
        let notes: i64 = sqlx::query_scalar("SELECT CAST(COUNT(*) AS BIGINT) FROM out_delivery WHERE payload LIKE '%Au parc%' AND event_id = 'e1'")
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
        assert_eq!(notes, 0, "{url}");

        // Tile t2 erased: its webhook and calls go with it.
        push(&c, json!({ "purge": [{ "id": "t2", "tbl": "tile", "updated_at": hlc(100, 6), "device_id": "dev1" }] })).await;
        let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
        assert_eq!(v["hooks"].as_array().unwrap().len(), 1, "{url}");
        assert_eq!(pending(&state).await, 1, "{url}");
    }
}

#[tokio::test]
async fn the_test_button_calls_now() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|_| {}).await;
    let rx = Receiver::start().await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    let id = create(
        &c,
        json!({ "tile_id": "t1", "name": "x", "url": rx.url, "format": "slack" }),
    )
    .await["hook"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (s, v, _) = c
        .req("POST", &format!("/api/v1/outhooks/{id}/test"), None, None)
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["status"], 200);
    assert_eq!(v["event"], "test");
    assert!(rx.take()[0].json()["text"]
        .as_str()
        .unwrap()
        .starts_with("🏃 Course · test de LifeLog · "));

    // A failing test says why, and the webhook shows it fails.
    rx.status.store(404, Ordering::SeqCst);
    let (_, v, _) = c
        .req("POST", &format!("/api/v1/outhooks/{id}/test"), None, None)
        .await;
    assert_eq!(v["status"], 404);
    let (_, v, _) = c.req("GET", "/api/v1/outhooks", None, None).await;
    assert!(v["hooks"][0]["failing_since"].is_string());
    let (_, v, _) = c
        .req(
            "GET",
            &format!("/api/v1/outhooks/{id}/deliveries"),
            None,
            None,
        )
        .await;
    assert_eq!(v["deliveries"].as_array().unwrap().len(), 2);

    // Nobody answers.
    let (_, v, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/outhooks/{id}"),
            Some(json!({ "url": "http://127.0.0.1:9/nobody" })),
            None,
        )
        .await;
    assert_eq!(v["hook"]["url"], "http://127.0.0.1:9/nobody");
    let (_, v, _) = c
        .req("POST", &format!("/api/v1/outhooks/{id}/test"), None, None)
        .await;
    assert!(v["status"].is_null());
    assert_eq!(v["error"], "cannot connect");

    // Switching to JSON gives it a secret, once.
    let (_, v, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/outhooks/{id}"),
            Some(json!({ "format": "json" })),
            None,
        )
        .await;
    assert!(v["secret"].as_str().unwrap().starts_with("whsec_"));
    let (_, v, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/outhooks/{id}"),
            Some(json!({ "format": "json" })),
            None,
        )
        .await;
    assert!(v["secret"].is_null());
}

#[tokio::test]
async fn local_addresses_can_be_refused() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|f| f.webhooks.local_targets = false).await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    for u in [
        "http://127.0.0.1:8123/api/webhook/x",
        "http://192.168.1.20/x",
        "http://[::1]/x",
        "http://localhost/x",
    ] {
        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/outhooks",
                Some(json!({ "tile_id": "t1", "name": "x", "url": u })),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{u} {v}");
    }
}

#[tokio::test]
async fn history_keeps_the_latest_attempts() {
    let _serial = SERIAL.lock().await;
    let state = state_with(|_| {}).await;
    let rx = Receiver::start().await;
    let c = login(&state).await;
    push(
        &c,
        json!({ "tile": [tile("t1", "Course", &hlc(60_000, 0))] }),
    )
    .await;
    let id = create(&c, json!({ "tile_id": "t1", "name": "x", "url": rx.url })).await["hook"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let events: Vec<Value> = (0..(send::HISTORY + 5) as u32)
        .map(|i| entry(&format!("e{i}"), "t1", i + 1))
        .collect();
    push(&c, json!({ "event": events })).await;
    while send::send_due(&state).await.unwrap() > 0 {}
    let kept: i64 =
        sqlx::query_scalar("SELECT CAST(COUNT(*) AS BIGINT) FROM out_delivery WHERE hook_id = $1")
            .bind(&id)
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
    assert_eq!(kept, send::HISTORY);
    let (_, v, _) = c
        .req(
            "GET",
            &format!("/api/v1/outhooks/{id}/deliveries"),
            None,
            None,
        )
        .await;
    assert_eq!(v["deliveries"].as_array().unwrap().len(), 20);
}

#[tokio::test]
async fn an_example_shows_what_would_be_sent_with_the_measures() {
    let _serial = SERIAL.lock().await;
    for (_, state) in backends().await {
        reset(&state).await;
        let c = login(&state).await;
        let mut field = json!({ "id": "f1", "tile_id": "run", "name": "Distance", "unit": "km", "sort_order": 0 });
        field["created_at"] = json!("2026-11-01T00:00:00.000Z");
        field["updated_at"] = json!(hlc(50_000, 1));
        field["device_id"] = json!("dev1");
        let mut stars = field.clone();
        stars["id"] = json!("f2");
        stars["name"] = json!("Note");
        stars["unit"] = json!("★");
        stars["sort_order"] = json!(1);
        push(
        &c,
        json!({ "tile": [tile("run", "Course", &hlc(60_000, 0)), span_tile("zz", "Sommeil")], "tile_field": [field, stars] }),
    )
    .await;

        let ask = |body: Value| {
            let c = &c;
            async move {
                let (s, v, _) = c
                    .req("POST", "/api/v1/outhooks/preview", Some(body), None)
                    .await;
                (s, v["preview"].as_str().unwrap_or_default().to_string())
            }
        };
        let (s, text) = ask(json!({ "tile_id": "run", "events": ["event.created"] })).await;
        assert_eq!(s, StatusCode::OK);
        let sent: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(sent["type"], "event.created");
        assert_eq!(
            sent["data"]["event"]["measures"],
            json!([{ "name": "Distance", "unit": "km", "value": 10.0 }, { "name": "Note", "unit": "★", "value": 4.0 }])
        );
        assert!(sent["data"]["event"].get("note").is_none());

        let (_, text) = ask(json!({ "tile_id": "zz", "events": ["span.started", "span.stopped"], "include_note": true })).await;
        let sent: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(sent["type"], "span.stopped");
        assert_eq!(sent["data"]["event"]["duration_minutes"], 60);
        assert_eq!(sent["data"]["event"]["note"], "…");

        for format in ["discord", "slack"] {
            let (_, text) = ask(json!({ "tile_id": "run", "format": format })).await;
            assert!(text.contains("Distance : 10 km"), "{text}");
        }
        let (_, text) = ask(json!({ "tile_id": "run", "format": "ntfy", "lang": "en" })).await;
        assert!(text.starts_with("Title: "), "{text}");
        assert!(text.contains("Distance: 10 km"), "{text}");

        let (s, _) = ask(json!({ "tile_id": "run", "events": [] })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _) = ask(json!({ "tile_id": "nope" })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        let (s, _) = ask(json!({})).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }
}
