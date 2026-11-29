//! Tests d'intégration de l'API, sur SQLite (toujours) et PostgreSQL (si LIFELOG_TEST_PG est défini).

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use lifelog_server::config::{Config, FileConfig};
use lifelog_server::{router, AppState};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn backends() -> Vec<(String, AppState)> {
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
            ..Default::default()
        };
        let state = AppState::new(Config::from_parts(file).unwrap())
            .await
            .unwrap();
        out.push((url, state));
    }
    out
}

struct Client {
    app: axum::Router,
    cookie: Option<String>,
}

impl Client {
    async fn req(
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

async fn login(state: &AppState) -> Client {
    let user = state.db.create_user(Some("Alex")).await.unwrap();
    let token = state.db.create_session(&user.id).await.unwrap();
    Client {
        app: router(state.clone()),
        cookie: Some(format!("lifelog_session={token}")),
    }
}

fn tracker(id: &str, name: &str, hlc: &str) -> Value {
    json!({
        "id": id, "name": name, "icon": "🏃", "color": null, "polarity": "good", "display_mode": "frequency",
        "goal_kind": "min", "goal_count": 3, "goal_period": "week", "sort_order": 0, "archived_at": null,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": hlc, "deleted_at": null, "device_id": "dev1"
    })
}

fn field(id: &str, tracker_id: &str, name: &str, unit: &str) -> Value {
    json!({
        "id": id, "tracker_id": tracker_id, "name": name, "unit": unit, "sort_order": 0,
        "created_at": "2026-11-25T08:00:00.000Z", "updated_at": "1795600000000-0000-dev1", "deleted_at": null, "device_id": "dev1"
    })
}

fn event(id: &str, tracker_id: &str, hlc: &str) -> Value {
    json!({
        "id": id, "tracker_id": tracker_id, "occurred_at": "2026-11-25T08:30:00.000Z", "tz_offset": 60,
        "measures": null, "note": "test", "created_at": "2026-11-25T08:30:00.000Z", "updated_at": hlc,
        "deleted_at": null, "device_id": "dev1"
    })
}

#[tokio::test]
async fn sync_push_pull_merge() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let anon = Client {
            app: router(state.clone()),
            cookie: None,
        };
        assert_eq!(
            anon.req("GET", "/api/v1/changes", None, None).await.0,
            StatusCode::UNAUTHORIZED,
            "{url}"
        );

        let changes = json!({ "changes": {
            "tracker": [tracker("t1", "Course", "1795600000000-0000-dev1")],
            "tracker_field": [field("f1", "t1", "Distance", "km")],
            "event": [event("e1", "t1", "1795600000001-0000-dev1"), event("e2", "t1", "1795600000002-0000-dev1"), {"id": "bad"}],
        }});
        let (s, v, _) = c
            .req("POST", "/api/v1/changes", Some(changes.clone()), None)
            .await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 4, "{url}");
        assert_eq!(v["summary"]["ignored"], 1, "{url}");

        // Idempotent.
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(changes), None).await;
        assert_eq!(v["summary"]["inserted"], 0, "{url}");
        assert_eq!(v["summary"]["ignored"], 5, "{url}");

        // Une version plus ancienne ne remplace pas, une plus récente oui.
        let older = json!({ "changes": { "tracker": [tracker("t1", "Vieux", "1795500000000-0000-dev2")] } });
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(older), None).await;
        assert_eq!(v["summary"]["ignored"], 1);
        let mut newer_t = tracker("t1", "Course à pied", "1795700000000-0000-dev2");
        newer_t["achievements"] = json!(0);
        let newer = json!({ "changes": { "tracker": [newer_t] } });
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(newer), None).await;
        assert_eq!(v["summary"]["updated"], 1);

        // Pull paginé : tout arrive, dans l'ordre, sans doublon.
        let mut cursor = 0;
        let mut seen = Vec::new();
        loop {
            let (s, v, _) = c
                .req(
                    "GET",
                    &format!("/api/v1/changes?since={cursor}&limit=2"),
                    None,
                    None,
                )
                .await;
            assert_eq!(s, StatusCode::OK);
            for t in ["tracker", "tracker_field", "event"] {
                for r in v["changes"][t].as_array().unwrap() {
                    seen.push(r["id"].as_str().unwrap().to_string());
                    assert!(r.get("user_id").is_none() && r.get("server_seq").is_none());
                }
            }
            cursor = v["cursor"].as_i64().unwrap();
            if !v["has_more"].as_bool().unwrap() {
                break;
            }
        }
        seen.sort();
        assert_eq!(seen, vec!["e1", "e2", "f1", "t1"], "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        assert_eq!(v["changes"]["tracker"][0]["name"], "Course à pied");
        assert_eq!(v["changes"]["tracker"][0]["goal_count"], 3);
        assert_eq!(v["changes"]["tracker"][0]["achievements"], 0, "{url}");

        // Isolation entre utilisateurs.
        let other = login(&state).await;
        let (_, v, _) = other
            .req("GET", "/api/v1/changes?since=0", None, None)
            .await;
        assert_eq!(
            v["changes"]["tracker"].as_array().unwrap().len(),
            0,
            "{url}"
        );
    }
}

#[tokio::test]
async fn purge_erases_rows_for_good() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data = json!({ "changes": {
            "tracker": [tracker("t1", "Cigarette", "1795600000000-0000-dev1"), tracker("t2", "Course", "1795600000000-0000-dev1")],
            "tracker_field": [field("f1", "t1", "Nombre", "")],
            "event": [event("e1", "t1", "1795600000001-0000-dev1"), event("e2", "t2", "1795600000001-0000-dev1"), event("e3", "t2", "1795600000002-0000-dev1")],
        }});
        c.req("POST", "/api/v1/changes", Some(data.clone()), None)
            .await;
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let cursor = v["cursor"].as_i64().unwrap();

        // Compteur t1 (avec champ et événement) et événement e3 effacés.
        let purge = json!({ "changes": { "purge": [
            {"id": "t1", "tbl": "tracker", "updated_at": "1795600000010-0000-dev1", "device_id": "dev1"},
            {"id": "e3", "tbl": "event", "updated_at": "1795600000011-0000-dev1", "device_id": "dev1"},
            {"id": "x", "tbl": "app_user", "updated_at": "1795600000011-0000-dev1", "device_id": "dev1"},
        ]}});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 2, "{url}");
        assert_eq!(v["summary"]["ignored"], 1, "{url}");

        // Plus aucune ligne en base, à part l'identifiant effacé.
        let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
        let uid = me["user"]["id"].as_str().unwrap().to_string();
        for (table, n) in [
            ("tracker", 1),
            ("tracker_field", 0),
            ("event", 1),
            ("purge", 2),
        ] {
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT COUNT(*) FROM {table} WHERE user_id = $1"
            )))
            .bind(&uid)
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
            assert_eq!(count, n, "{url} {table}");
        }

        // Les autres appareils reçoivent l'effacement.
        let (_, v, _) = c
            .req(
                "GET",
                &format!("/api/v1/changes?since={cursor}"),
                None,
                None,
            )
            .await;
        let ids: Vec<&str> = v["changes"]["purge"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["t1", "e3"], "{url}");
        assert!(v["changes"]["purge"][0].get("user_id").is_none());

        // Un appareil en retard qui renvoie les anciennes lignes, même plus récentes, ne les fait pas revenir.
        let stale = json!({ "changes": {
            "tracker": [tracker("t1", "Cigarette", "1795700000000-0000-dev2")],
            "tracker_field": [field("f1", "t1", "Nombre", "")],
            "event": [event("e1", "t1", "1795700000001-0000-dev2"), event("e3", "t2", "1795700000002-0000-dev2")],
        }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(stale), None).await;
        assert_eq!(v["summary"]["ignored"], 4, "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/export?format=json", None, None).await;
        assert_eq!(v["trackers"].as_array().unwrap().len(), 1, "{url}");
        assert_eq!(v["events"].as_array().unwrap().len(), 1, "{url}");
        assert!(v.get("purge").is_none(), "{url}");
    }
}

#[tokio::test]
async fn tokens_webhooks_export_import() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let push = json!({ "changes": {
            "tracker": [tracker("t1", "Tension", "1795600000000-0000-dev1")],
            "tracker_field": [field("sys", "t1", "Systolique", "mm[Hg]"), field("dia", "t1", "Diastolique", "mm[Hg]")],
        }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;

        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "Raccourci", "scope": "webhook", "tracker_id": "t1"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        let secret = v["secret"].as_str().unwrap().to_string();
        assert!(secret.starts_with("lt_") && secret.len() > 40);
        assert!(v["webhook_url"]
            .as_str()
            .unwrap()
            .starts_with("https://lifelog.example.org/hooks/lt_"));

        let anon = Client {
            app: router(state.clone()),
            cookie: None,
        };
        // Webhook par URL, corps vide.
        let (s, _, _) = anon
            .req("POST", &format!("/hooks/{secret}"), None, None)
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        // Webhook par en-tête, mesures par nom.
        let (s, v, _) = anon
            .req("POST", "/hooks", Some(json!({"measures": {"systolique": 12.5, "Diastolique": "8,2"}, "note": "matin"})), Some(&secret))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        let m: Value = serde_json::from_str(v["measures"].as_str().unwrap()).unwrap();
        assert_eq!(m["sys"], 12.5);
        assert_eq!(m["dia"], 8.2);
        // Mauvais jeton, mesure inconnue, portée insuffisante.
        assert_eq!(
            anon.req("POST", "/hooks/lt_nope", None, None).await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            anon.req(
                "POST",
                "/hooks",
                Some(json!({"measures": {"x": 1}})),
                Some(&secret)
            )
            .await
            .0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            anon.req("GET", "/api/v1/export", None, Some(&secret))
                .await
                .0,
            StatusCode::FORBIDDEN
        );

        // Jeton d'export.
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "Backup", "scope": "export:read"})),
                None,
            )
            .await;
        let exp = v["secret"].as_str().unwrap().to_string();
        let (s, json_export, _) = anon
            .req("GET", "/api/v1/export?format=json", None, Some(&exp))
            .await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(json_export["format"], "lifelog");
        assert_eq!(json_export["events"].as_array().unwrap().len(), 2, "{url}");
        let (s, _, sqlite) = anon
            .req("GET", "/api/v1/export?format=sqlite", None, Some(&exp))
            .await;
        assert_eq!(s, StatusCode::OK);
        assert!(sqlite.starts_with(b"SQLite format 3\0"));

        // Import du fichier SQLite par un autre utilisateur : tout arrive.
        let other = login(&state).await;
        let req = Request::builder()
            .method("POST")
            .uri("/api/v1/import")
            .header("cookie", other.cookie.clone().unwrap())
            .body(Body::from(sqlite.clone()))
            .unwrap();
        let res = other.app.clone().oneshot(req).await.unwrap();
        let st = res.status();
        let body: Value =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(st, StatusCode::OK, "{url} {body}");
        assert_eq!(body["summary"]["inserted"], 5, "{url} {body}");
        // Et l'import JSON est idempotent.
        let (_, v, _) = other
            .req("POST", "/api/v1/import", Some(json_export), None)
            .await;
        assert_eq!(v["summary"]["inserted"], 0, "{url} {v}");

        // Révocation.
        let (_, v, _) = c.req("GET", "/api/v1/tokens", None, None).await;
        let id = v["tokens"][0]["id"].as_str().unwrap().to_string();
        assert!(v["tokens"][0]["last_used_at"].is_string());
        assert_eq!(
            c.req("DELETE", &format!("/api/v1/tokens/{id}"), None, None)
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            anon.req("POST", &format!("/hooks/{secret}"), None, None)
                .await
                .0,
            StatusCode::NOT_FOUND
        );
    }
}

#[tokio::test]
async fn webhooks_start_and_stop_periods() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let mut sleep = tracker("sleep", "Sommeil", "1795600000000-0000-dev1");
        sleep["span"] = json!(1);
        let mut planned = event("planned", "sleep", "1795600000000-0000-dev1");
        planned["occurred_at"] = json!("2099-01-01T22:00:00.000Z");
        planned["ended_at"] = Value::Null;
        let push = json!({ "changes": {
            "tracker": [sleep, tracker("run", "Course", "1795600000000-0000-dev1")],
            "tracker_field": [field("q", "sleep", "Qualité", "")],
            "event": [planned],
        }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "Nuit", "scope": "webhook", "tracker_id": "sleep"})),
                None,
            )
            .await;
        let hook = format!("/hooks/{}", v["secret"].as_str().unwrap());
        let secret = v["secret"].as_str().unwrap().to_string();
        let anon = Client {
            app: router(state.clone()),
            cookie: None,
        };

        // Nothing running yet: a planned (future) period is not running.
        let (s, v, _) = anon
            .req("POST", &format!("{hook}?action=stop"), None, None)
            .await;
        assert_eq!(s, StatusCode::CONFLICT, "{url} {v}");

        // Start with an empty POST and the action in the query string.
        let (s, started, _) = anon
            .req("POST", &format!("{hook}?action=start"), None, None)
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {started}");
        assert!(started["ended_at"].is_null());
        let (s, _, _) = anon
            .req("POST", &format!("{hook}?action=start"), None, None)
            .await;
        assert_eq!(s, StatusCode::CONFLICT, "{url}");
        let (s, _, _) = anon
            .req(
                "POST",
                &format!("{hook}?action=start"),
                Some(json!({"ended_at": "2026-11-29T08:00:00Z"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CONFLICT, "{url}");

        // Stop through the header form, with a note and a measure: same event, now ended.
        let (s, v, _) = anon
            .req(
                "POST",
                "/hooks",
                Some(json!({"action": "stop", "note": "bien dormi", "measures": {"qualité": 4}})),
                Some(&secret),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["id"], started["id"]);
        assert!(v["ended_at"].is_string());
        assert_eq!(v["note"], "bien dormi");
        let m: Value = serde_json::from_str(v["measures"].as_str().unwrap()).unwrap();
        assert_eq!(m["q"], 4.0);
        let (s, _, _) = anon
            .req("POST", &format!("{hook}?action=stop"), None, None)
            .await;
        assert_eq!(s, StatusCode::CONFLICT, "{url}");

        // Toggle: one button starts, the next press ends.
        let (s, a, _) = anon
            .req("POST", &hook, Some(json!({"action": "toggle"})), None)
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {a}");
        let (s, b, _) = anon
            .req("POST", &hook, Some(json!({"action": "toggle"})), None)
            .await;
        assert_eq!(s, StatusCode::OK, "{url} {b}");
        assert_eq!(a["id"], b["id"]);
        // An end before the start is refused.
        let (s, _, _) = anon
            .req("POST", &format!("{hook}?action=start"), None, None)
            .await;
        assert_eq!(s, StatusCode::CREATED);
        let (s, _, _) = anon
            .req(
                "POST",
                &hook,
                Some(json!({"action": "stop", "ended_at": "2020-01-01T00:00:00Z"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let (s, _, _) = anon
            .req(
                "POST",
                &hook,
                Some(json!({"action": "stop", "ended_at": "2099-01-01T00:00:00+01:00"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{url}");

        // A whole period in one call, as before.
        let (s, v, _) = anon
            .req(
                "POST",
                &hook,
                Some(json!({"occurred_at": "2026-11-27T22:30:00+01:00", "ended_at": "2026-11-28T06:45:00+01:00"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        assert_eq!(v["occurred_at"], "2026-11-27T21:30:00.000Z");
        assert_eq!(v["ended_at"], "2026-11-28T05:45:00.000Z");
        let (s, _, _) = anon
            .req(
                "POST",
                &hook,
                Some(json!({"occurred_at": "2026-11-28T06:45:00Z", "ended_at": "2026-11-27T22:30:00Z"})),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");

        // Actions are for span trackers only; plain events there are unchanged.
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "API", "scope": "events:write"})),
                None,
            )
            .await;
        let api = v["secret"].as_str().unwrap().to_string();
        let (s, _, _) = anon
            .req(
                "POST",
                "/api/v1/trackers/run/events",
                Some(json!({"action": "start"})),
                Some(&api),
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let (s, _, _) = anon
            .req(
                "POST",
                "/api/v1/trackers/run/events?action=bogus",
                None,
                Some(&api),
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let (s, _, _) = anon
            .req("POST", "/api/v1/trackers/run/events", None, Some(&api))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        // Session users can start and stop too.
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/trackers/sleep/events?action=start",
                None,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/trackers/sleep/events?action=stop",
                None,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{url}");

        // Every period ended: no event without an end is left behind, but the planned one.
        let (_, export, _) = c.req("GET", "/api/v1/export?format=json", None, None).await;
        let open: Vec<_> = export["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["tracker_id"] == "sleep" && e["ended_at"].is_null())
            .map(|e| e["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(open, vec!["planned".to_string()], "{url}");
    }
}

#[tokio::test]
async fn webhooks_follow_their_tracker() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let push = json!({ "changes": { "tracker": [tracker("t1", "Cigarette", "1795600000000-0000-dev1")] }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "NFC", "scope": "webhook", "tracker_id": "t1"})),
                None,
            )
            .await;
        let hook = format!("/hooks/{}", v["secret"].as_str().unwrap());
        let anon = Client {
            app: router(state.clone()),
            cookie: None,
        };
        assert_eq!(
            anon.req("POST", &hook, None, None).await.0,
            StatusCode::CREATED,
            "{url}"
        );

        // In the trash: calls are refused, and nothing is added.
        let mut trashed = tracker("t1", "Cigarette", "1795600000001-0000-dev1");
        trashed["deleted_at"] = json!("2026-11-29T08:00:00.000Z");
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tracker": [trashed] }})),
            None,
        )
        .await;
        assert_eq!(
            anon.req("POST", &hook, None, None).await.0,
            StatusCode::NOT_FOUND,
            "{url}"
        );

        // Restored: the same webhook works again.
        let restored = tracker("t1", "Cigarette", "1795600000002-0000-dev1");
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tracker": [restored] }})),
            None,
        )
        .await;
        assert_eq!(
            anon.req("POST", &hook, None, None).await.0,
            StatusCode::CREATED,
            "{url}"
        );

        // Deleted for good: the webhook goes with it.
        let purge = json!({ "changes": { "purge": [
            {"id": "t1", "tbl": "tracker", "updated_at": "1795600000003-0000-dev1", "device_id": "dev1"},
        ]}});
        c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(
            anon.req("POST", &hook, None, None).await.0,
            StatusCode::NOT_FOUND,
            "{url}"
        );
        let (_, v, _) = c.req("GET", "/api/v1/tokens", None, None).await;
        assert_eq!(v["tokens"].as_array().unwrap().len(), 0, "{url} {v}");
    }
}

#[tokio::test]
async fn health_and_registration_config() {
    let mut file = FileConfig::default();
    let dir = tempfile::tempdir().unwrap().keep();
    file.database_url = Some(format!("sqlite://{}/h.db?mode=rwc", dir.display()));
    file.registration.enabled = false;
    let toml_cfg: FileConfig = toml::from_str(
        r#"
        [auth.oidc.pocket-id]
        issuer = "https://id.example.org"
        client_id = "lifelog"
        client_secret = "s"
        display_name = "Pocket ID"
        "#,
    )
    .unwrap();
    file.auth.oidc = toml_cfg.auth.oidc;
    let state = AppState::new(Config::from_parts(file).unwrap())
        .await
        .unwrap();
    let c = Client {
        app: router(state.clone()),
        cookie: None,
    };
    let (_, v, _) = c.req("GET", "/api/v1/health", None, None).await;
    assert_eq!(v["auth"]["registration"], false);
    assert_eq!(v["auth"]["passkey_registration"], false);
    assert_eq!(v["auth"]["oidc"][0]["name"], "Pocket ID");
    // Inscription par passkey refusée quand fermée.
    assert_eq!(
        c.req(
            "POST",
            "/auth/passkey/register/start",
            Some(json!({})),
            None
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    // Connexion par passkey : le défi est généré.
    let (s, v, _) = c.req("POST", "/auth/passkey/login/start", None, None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(v["options"]["publicKey"]["challenge"].is_string());
}

#[tokio::test]
async fn static_files_are_revalidated() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<!doctype html>").unwrap();
    std::fs::write(dir.path().join("sw.js"), "// sw").unwrap();
    std::fs::create_dir(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/index-abc.js"), "// js").unwrap();
    let db = tempfile::tempdir().unwrap();
    let file = FileConfig {
        database_url: Some(format!("sqlite://{}/t.db?mode=rwc", db.path().display())),
        public_url: Some("https://lifelog.example.org".into()),
        static_dir: Some(dir.path().to_path_buf()),
        ..Default::default()
    };
    let state = AppState::new(Config::from_parts(file).unwrap())
        .await
        .unwrap();
    let app = router(state);
    let get = |uri: &'static str| {
        Request::builder()
            .uri(uri)
            .header("if-modified-since", "Thu, 01 Jan 2099 00:00:00 GMT")
            .body(Body::empty())
            .unwrap()
    };

    // sw.js: no Last-Modified, and an old validator never yields a 304 (Nix store mtimes are all 1970).
    let res = app.clone().oneshot(get("/sw.js")).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["cache-control"], "no-cache");
    assert!(res.headers().get("last-modified").is_none());

    // SPA fallback goes to index.html with the same policy.
    let res = app.clone().oneshot(get("/anything")).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["cache-control"], "no-cache");

    let res = app
        .clone()
        .oneshot(get("/assets/index-abc.js"))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers()["cache-control"]
        .to_str()
        .unwrap()
        .contains("immutable"));
}

#[tokio::test]
async fn calendar_events_follow_the_calendar() {
    use chrono::{Duration, Utc};
    use lifelog_server::calendar::{self, ics};
    let fmt = |d: chrono::DateTime<Utc>| d.format("%Y%m%dT%H%M%SZ").to_string();
    let soon = Utc::now() + Duration::days(14);
    let later = Utc::now() + Duration::days(40);
    let past = Utc::now() - Duration::days(30);
    let cal = |events: &[(&str, chrono::DateTime<Utc>, &str, &str)]| {
        let mut s = String::from("BEGIN:VCALENDAR\r\nX-WR-CALNAME:Nos spectacles\r\n");
        for (uid, at, title, status) in events {
            s += &format!(
                "BEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:{}\r\nSUMMARY:{title}\r\nLOCATION:Paris\r\nSTATUS:{status}\r\nEND:VEVENT\r\n",
                fmt(*at)
            );
        }
        s + "END:VCALENDAR\r\n"
    };
    for (url, state) in backends().await {
        let user = state.db.create_user(Some("Alex")).await.unwrap();
        let uid = user.id.as_str();
        let rows = |v: Value| serde_json::from_value::<lifelog_server::db::ChangeSet>(v).unwrap();
        state
            .db
            .apply(
                uid,
                &rows(
                    json!({ "tracker": [tracker("t1", "Spectacles", "1795600000000-0000-dev1")] }),
                ),
            )
            .await
            .unwrap();
        let sync = |text: String| {
            let state = state.clone();
            async move {
                let events = ics::parse(&text, chrono_tz::Europe::Paris).events;
                let (changes, stats) = calendar::plan(
                    &state,
                    uid,
                    "t1",
                    "feed1",
                    "Nos spectacles",
                    &events,
                    Utc::now(),
                )
                .await
                .unwrap();
                state.db.apply(uid, &changes).await.unwrap();
                stats
            }
        };
        let first = cal(&[
            ("a", soon, "Le Roi Lion", "CONFIRMED"),
            ("b", later, "Muse", "CONFIRMED"),
            ("c", past, "Starmania", "CONFIRMED"),
        ]);
        let s = sync(first.clone()).await;
        assert_eq!((s.added, s.upcoming, s.past), (3, 2, 1), "{url}");
        // Same calendar again: nothing to do.
        let s = sync(first).await;
        assert_eq!((s.added, s.updated, s.removed), (0, 0, 0), "{url}");

        let id = |u: &str| calendar::event_id("t1", u, None);
        let get = |u: &'static str| {
            let state = state.clone();
            let want = id(u);
            async move {
                state
                    .db
                    .calendar_events(uid, "t1")
                    .await
                    .unwrap()
                    .into_iter()
                    .find(|r| r["id"] == json!(want))
                    .unwrap()
            }
        };
        assert_eq!(
            get("a").await["note"],
            json!("Le Roi Lion · Paris"),
            "{url}"
        );

        // The user writes a note on « Starmania » and rates it.
        let mut c = get("c").await;
        c["note"] = json!("Génial");
        c["measures"] = json!("{\"f1\":9}");
        c["updated_at"] = json!(format!("{:013}-0000-dev1", Utc::now().timestamp_millis()));
        state
            .db
            .apply(uid, &rows(json!({ "event": [c] })))
            .await
            .unwrap();

        // Muse moves, Le Roi Lion leaves the calendar, Starmania is renamed.
        let moved = later + Duration::days(1);
        let s = sync(cal(&[
            ("b", moved, "Muse", "CONFIRMED"),
            ("c", past, "Starmania (tournée)", "CONFIRMED"),
        ]))
        .await;
        assert_eq!((s.updated, s.removed), (2, 1), "{url}");
        assert!(!get("a").await["deleted_at"].is_null(), "{url}");
        let c = get("c").await;
        assert_eq!(c["note"], json!("Génial"), "{url}: the user's note stays");
        assert_eq!(c["measures"], json!("{\"f1\":9}"), "{url}");
        assert!(
            c["source"]
                .as_str()
                .unwrap()
                .contains("Starmania (tournée)"),
            "{url}"
        );

        // A cancelled show goes to the trash, and does not come back.
        let s = sync(cal(&[
            ("b", moved, "Muse", "CANCELLED"),
            ("c", past, "Starmania (tournée)", "CONFIRMED"),
        ]))
        .await;
        assert_eq!(s.removed, 1, "{url}");
        let s = sync(cal(&[
            ("b", moved, "Muse", "CONFIRMED"),
            ("c", past, "Starmania (tournée)", "CONFIRMED"),
        ]))
        .await;
        assert_eq!((s.added, s.updated), (0, 0), "{url}: trashed stays trashed");

        // A past event that leaves the calendar stays: it happened.
        let s = sync(cal(&[])).await;
        assert_eq!(s.removed, 0, "{url}");
        assert!(get("c").await["deleted_at"].is_null(), "{url}");
    }
}

#[tokio::test]
async fn calendar_routes() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let (s, v, _) = c.req("GET", "/api/v1/calendars", None, None).await;
        assert_eq!(s, StatusCode::OK, "{url}");
        assert_eq!(v["calendars"], json!([]), "{url}");
        // Unknown tracker, then a local address: refused before anything is stored.
        let body = |t: &str, link: &str| json!({ "tracker_id": t, "source": { "kind": "link", "url": link } });
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/calendars",
                Some(body("nope", "webcal://example.org/a")),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let push = json!({ "changes": { "tracker": [tracker("t1", "Spectacles", "1795600000000-0000-dev1")] } });
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/calendars",
                Some(body("t1", "http://192.168.1.4/a.ics")),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url} {v}");
        // An unreachable link is stored, its error shown, its secret never sent back.
        let (s, v, raw) = c
            .req(
                "POST",
                "/api/v1/calendars",
                Some(body("t1", "webcal://calendar.invalid/published/2/SECRET")),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        assert_eq!(v["calendar"]["hint"], json!("calendar.invalid/…"), "{url}");
        assert!(!v["calendar"]["last_error"].is_null(), "{url} {v}");
        assert!(!String::from_utf8_lossy(&raw).contains("SECRET"), "{url}");
        let id = v["calendar"]["id"].as_str().unwrap().to_string();
        let (_, v, _) = c.req("GET", "/api/v1/calendars", None, None).await;
        assert_eq!(v["calendars"][0]["id"], json!(id), "{url}");
        let (s, _, _) = c
            .req("DELETE", &format!("/api/v1/calendars/{id}"), None, None)
            .await;
        assert_eq!(s, StatusCode::NO_CONTENT, "{url}");
    }
}
