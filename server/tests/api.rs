//! Integration tests of the API, on SQLite (always) and PostgreSQL (if LIFELOG_TEST_PG is set).

mod common;

use axum::body::Body;
use axum::http::Request;
use axum::http::StatusCode;
use common::*;
use http_body_util::BodyExt;
use lifelog_server::config::Config;
use lifelog_server::config::FileConfig;
use lifelog_server::router;
use lifelog_server::AppState;
use serde_json::json;
use serde_json::Value;
use tower::ServiceExt;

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
            "tile": [tile("t1", "Course", "1795600000000-0000-dev1")],
            "tile_field": [field("f1", "t1", "Distance", "km")],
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

        // An older version does not replace, a newer one does.
        let older =
            json!({ "changes": { "tile": [tile("t1", "Vieux", "1795500000000-0000-dev2")] } });
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(older), None).await;
        assert_eq!(v["summary"]["ignored"], 1);
        let mut newer_t = tile("t1", "Course à pied", "1795700000000-0000-dev2");
        newer_t["achievements"] = json!(0);
        let newer = json!({ "changes": { "tile": [newer_t] } });
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(newer), None).await;
        assert_eq!(v["summary"]["updated"], 1);

        // Paginated pull: everything arrives, in order, without duplicates.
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
            for t in ["tile", "tile_field", "event"] {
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
        assert_eq!(v["changes"]["tile"][0]["name"], "Course à pied");
        assert_eq!(v["changes"]["tile"][0]["goal_count"], 3);
        assert_eq!(v["changes"]["tile"][0]["achievements"], 0, "{url}");

        // Isolation between users.
        let other = login(&state).await;
        let (_, v, _) = other
            .req("GET", "/api/v1/changes?since=0", None, None)
            .await;
        assert_eq!(v["changes"]["tile"].as_array().unwrap().len(), 0, "{url}");
    }
}

/// ADR 0001: an older app leaves out the columns it does not know; they stay as stored.
#[tokio::test]
async fn a_column_left_out_is_kept() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let mut t = tile("t1", "Course", "1795600000000-0000-dev1");
        t["tags"] = json!("[\"sport\"]");
        t["pinned"] = json!(1);
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/changes",
                Some(json!({ "changes": { "tile": [t] } })),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{url}");

        // An older app renames the tile: its row has no `tags` and no `pinned`.
        let mut old = tile("t1", "Course à pied", "1795700000000-0000-dev2");
        let o = old.as_object_mut().unwrap();
        o.remove("tags");
        o.remove("pinned");
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/changes",
                Some(json!({ "changes": { "tile": [old] } })),
                None,
            )
            .await;
        assert_eq!(v["summary"]["updated"], 1, "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let got = &v["changes"]["tile"][0];
        assert_eq!(got["name"], "Course à pied", "{url}");
        assert_eq!(got["tags"], "[\"sport\"]", "{url}");
        assert_eq!(got["pinned"], 1, "{url}");

        // An explicit null still clears.
        let mut clear = tile("t1", "Course à pied", "1795800000000-0000-dev1");
        clear["tags"] = Value::Null;
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tile": [clear] } })),
            None,
        )
        .await;
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        assert_eq!(v["changes"]["tile"][0]["tags"], Value::Null, "{url}");
        assert_eq!(v["changes"]["tile"][0]["pinned"], 1, "{url}");

        // A new row without the column gets nothing in it.
        let mut fresh = tile("t2", "Vélo", "1795800000001-0000-dev2");
        fresh.as_object_mut().unwrap().remove("tags");
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tile": [fresh] } })),
            None,
        )
        .await;
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let t2 = v["changes"]["tile"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "t2")
            .unwrap();
        assert_eq!(t2["tags"], Value::Null, "{url}");
    }
}

#[tokio::test]
async fn source_looks_sync_and_are_not_erasable() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let look = |id: &str, name: Option<&str>, icon: Option<&str>, at: &str| json!({ "id": id, "name": name, "icon": icon, "updated_at": at, "device_id": "dev1" });
        let push = json!({ "changes": { "source_look": [
            look("strava", Some("Sorties"), Some("🚵"), "1795600000000-0000-dev1"),
            look("forge:a1", None, Some("🏡"), "1795600000001-0000-dev1"),
            look("health", Some(&"x".repeat(61)), None, "1795600000002-0000-dev1"),
        ] }});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 2, "{url}");
        assert_eq!(v["summary"]["ignored"], 1, "{url}");

        // A newer look wins, an older one is ignored.
        let newer = json!({ "changes": { "source_look": [look("strava", Some("Sport"), None, "1795700000000-0000-dev2")] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(newer), None).await;
        assert_eq!(v["summary"]["updated"], 1, "{url}");
        let older = json!({ "changes": { "source_look": [look("strava", Some("Vieux"), None, "1795500000000-0000-dev3")] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(older), None).await;
        assert_eq!(v["summary"]["ignored"], 1, "{url}");

        // Another device pulls them.
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let rows = v["changes"]["source_look"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{url} {v}");
        let strava = rows.iter().find(|r| r["id"] == "strava").unwrap();
        assert_eq!(strava["name"], "Sport", "{url}");

        // Not erasable: a purge naming a look is refused.
        let purge = json!({ "changes": { "purge": [{ "id": "strava", "tbl": "source_look", "updated_at": "1795800000000-0000-dev1", "device_id": "dev1" }] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(v["summary"]["ignored"], 1, "{url}");
    }
}

#[tokio::test]
async fn the_order_of_tags_syncs_and_is_not_erasable() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let row = |id: &str, pos: i64, at: &str| json!({ "id": id, "name": id, "position": pos, "deleted": 0, "updated_at": at, "device_id": "dev1" });
        let push = json!({ "changes": { "tag_order": [
            row("Sport", 0, "1795600000000-0000-dev1"),
            row("Santé", 1, "1795600000001-0000-dev1"),
            row("bad", -1, "1795600000002-0000-dev1"),
        ] }});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 2, "{url}");
        assert_eq!(v["summary"]["ignored"], 1, "{url}");
        // The newest place wins.
        let newer =
            json!({ "changes": { "tag_order": [row("Sport", 5, "1795700000000-0000-dev2")] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(newer), None).await;
        assert_eq!(v["summary"]["updated"], 1, "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let rows = v["changes"]["tag_order"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{url} {v}");
        assert_eq!(
            rows.iter().find(|r| r["id"] == "Sport").unwrap()["position"],
            5,
            "{url}"
        );
        // A deleted tag is a row too (rows are never erased), and a deleted flag other than 0 or 1 is refused.
        let gone = json!({ "changes": { "tag_order": [
            { "id": "sport", "name": "Sport", "position": 5, "deleted": 1, "updated_at": "1795750000000-0000-dev2", "device_id": "dev2" },
            { "id": "weird", "name": "Weird", "position": 1, "deleted": 2, "updated_at": "1795750000001-0000-dev2", "device_id": "dev2" },
        ] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(gone), None).await;
        assert_eq!(v["summary"]["inserted"], 1, "{url} {v}");
        assert_eq!(v["summary"]["ignored"], 1, "{url} {v}");
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let rows = v["changes"]["tag_order"].as_array().unwrap();
        assert_eq!(
            rows.iter().find(|r| r["id"] == "sport").unwrap()["deleted"],
            1,
            "{url}"
        );
        // Not erasable.
        let purge = json!({ "changes": { "purge": [{ "id": "Sport", "tbl": "tag_order", "updated_at": "1795800000000-0000-dev1", "device_id": "dev1" }] }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(v["summary"]["ignored"], 1, "{url}");
    }
}

#[tokio::test]
async fn purging_a_tile_erases_its_connector_links() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data = json!({ "changes": {
            "tile": [tile("t1", "Games", "1795600000000-0000-dev1"), tile("t2", "Course", "1795600000000-0000-dev1")],
        }});
        c.req("POST", "/api/v1/changes", Some(data), None).await;
        let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
        let uid = me["user"]["id"].as_str().unwrap().to_string();
        let settings = serde_json::Map::new();
        let acc = state
            .db
            .insert_connector_account(&uid, "steam", "Gabe", &settings, None)
            .await
            .unwrap();
        for t in ["t1", "t2"] {
            state
                .db
                .insert_connector_link(&uid, &acc.id, "steam", t, &settings)
                .await
                .unwrap();
        }
        let purge = json!({ "changes": { "purge": [
            {"id": "t1", "tbl": "tile", "updated_at": "1795600000010-0000-dev1", "device_id": "dev1"},
        ]}});
        c.req("POST", "/api/v1/changes", Some(purge), None).await;
        let left: Vec<String> = state
            .db
            .connector_links_of(&acc.id)
            .await
            .unwrap()
            .into_iter()
            .map(|l| l.tile_id)
            .collect();
        assert_eq!(left, vec!["t2".to_string()], "{url}");
    }
}

#[tokio::test]
async fn the_orphan_connector_links_migration_keeps_the_live_ones() {
    let sql = include_str!("../migrations/sqlite/0024_connector_link_orphans.sql");
    let state = state_with(|_| {}).await;
    let c = login(&state).await;
    let data = json!({ "changes": { "tile": [tile("t1", "Games", "1795600000000-0000-dev1")] }});
    c.req("POST", "/api/v1/changes", Some(data), None).await;
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap().to_string();
    let settings = serde_json::Map::new();
    let acc = state
        .db
        .insert_connector_account(&uid, "steam", "Gabe", &settings, None)
        .await
        .unwrap();
    for t in ["t1", "gone"] {
        state
            .db
            .insert_connector_link(&uid, &acc.id, "steam", t, &settings)
            .await
            .unwrap();
    }
    sqlx::query(sql).execute(&state.db.pool).await.unwrap();
    let left: Vec<String> = state
        .db
        .connector_links_of(&acc.id)
        .await
        .unwrap()
        .into_iter()
        .map(|l| l.tile_id)
        .collect();
    assert_eq!(left, vec!["t1".to_string()]);
}

#[tokio::test]
async fn purge_erases_rows_for_good() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data = json!({ "changes": {
            "tile": [tile("t1", "Cigarette", "1795600000000-0000-dev1"), tile("t2", "Course", "1795600000000-0000-dev1")],
            "tile_field": [field("f1", "t1", "Nombre", "")],
            "event": [event("e1", "t1", "1795600000001-0000-dev1"), event("e2", "t2", "1795600000001-0000-dev1"), event("e3", "t2", "1795600000002-0000-dev1")],
        }});
        c.req("POST", "/api/v1/changes", Some(data.clone()), None)
            .await;
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let cursor = v["cursor"].as_i64().unwrap();

        // Tile t1 (with field and event) and event e3 erased.
        let purge = json!({ "changes": { "purge": [
            {"id": "t1", "tbl": "tile", "updated_at": "1795600000010-0000-dev1", "device_id": "dev1"},
            {"id": "e3", "tbl": "event", "updated_at": "1795600000011-0000-dev1", "device_id": "dev1"},
            {"id": "x", "tbl": "app_user", "updated_at": "1795600000011-0000-dev1", "device_id": "dev1"},
        ]}});
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(purge), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        assert_eq!(v["summary"]["inserted"], 2, "{url}");
        assert_eq!(v["summary"]["ignored"], 1, "{url}");

        // No row left in the database, apart from the erased id.
        let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
        let uid = me["user"]["id"].as_str().unwrap().to_string();
        for (table, n) in [("tile", 1), ("tile_field", 0), ("event", 1), ("purge", 2)] {
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT COUNT(*) FROM {table} WHERE user_id = $1"
            )))
            .bind(&uid)
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
            assert_eq!(count, n, "{url} {table}");
        }

        // The other devices receive the erasure.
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

        // A late device that sends back the old rows, even newer ones, does not bring them back.
        let stale = json!({ "changes": {
            "tile": [tile("t1", "Cigarette", "1795700000000-0000-dev2")],
            "tile_field": [field("f1", "t1", "Nombre", "")],
            "event": [event("e1", "t1", "1795700000001-0000-dev2"), event("e3", "t2", "1795700000002-0000-dev2")],
        }});
        let (_, v, _) = c.req("POST", "/api/v1/changes", Some(stale), None).await;
        assert_eq!(v["summary"]["ignored"], 4, "{url}");
        let (_, v, _) = c.req("GET", "/api/v1/export?format=json", None, None).await;
        assert_eq!(v["tiles"].as_array().unwrap().len(), 1, "{url}");
        assert_eq!(v["events"].as_array().unwrap().len(), 1, "{url}");
        assert!(v.get("purge").is_none(), "{url}");
    }
}

async fn live_tiles(c: &common::Client) -> usize {
    let (_, v, _) = c.req("GET", "/api/v1/export?format=json", None, None).await;
    v["tiles"].as_array().unwrap().len()
}

#[tokio::test]
async fn an_erasure_can_be_lifted_and_made_again() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let post = |changes: serde_json::Value| {
            let c = &c;
            async move {
                c.req(
                    "POST",
                    "/api/v1/changes",
                    Some(json!({ "changes": changes })),
                    None,
                )
                .await
            }
        };
        let purge = |at: &str, lifted: i64| json!({ "purge": [{"id": "t1", "tbl": "tile", "updated_at": at, "device_id": "dev1", "lifted": lifted}] });
        let rows = |at: &str| json!({ "tile": [tile("t1", "Cigarette", at)] });
        post(rows("1795600000000-0000-dev1")).await;
        post(purge("1795600000010-0000-dev1", 0)).await;
        assert_eq!(live_tiles(&c).await, 0, "{url}");

        // Erased: the row does not come back.
        post(rows("1795600000020-0000-dev1")).await;
        assert_eq!(live_tiles(&c).await, 0, "{url}");

        // A lift older than the erasure changes nothing.
        let (_, v, _) = post(purge("1795600000005-0000-dev1", 1)).await;
        assert_eq!(v["summary"]["ignored"], 1, "{url}");
        post(rows("1795600000021-0000-dev1")).await;
        assert_eq!(live_tiles(&c).await, 0, "{url}");

        // Lifted: the other devices hear about it, and the row comes back.
        let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
        let before = v["cursor"].as_i64().unwrap();
        post(purge("1795600000030-0000-dev1", 1)).await;
        let (_, v, _) = c
            .req(
                "GET",
                &format!("/api/v1/changes?since={before}"),
                None,
                None,
            )
            .await;
        assert_eq!(v["changes"]["purge"][0]["lifted"], 1, "{url}");
        post(rows("1795600000031-0000-dev1")).await;
        assert_eq!(live_tiles(&c).await, 1, "{url}");

        // Erased again: gone for good, and every device hears about that too.
        post(purge("1795600000040-0000-dev1", 0)).await;
        assert_eq!(live_tiles(&c).await, 0, "{url}");
        post(rows("1795600000041-0000-dev1")).await;
        assert_eq!(live_tiles(&c).await, 0, "{url}");
        let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
        let uid = me["user"]["id"].as_str().unwrap().to_string();
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM purge WHERE user_id = $1")
            .bind(&uid)
            .fetch_one(&state.db.pool)
            .await
            .unwrap();
        assert_eq!(n, 1, "{url}: one row per erased id");
    }
}

#[tokio::test]
async fn tokens_webhooks_export_import() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let push = json!({ "changes": {
            "tile": [tile("t1", "Tension", "1795600000000-0000-dev1")],
            "tile_field": [field("sys", "t1", "Systolique", "mm[Hg]"), field("dia", "t1", "Diastolique", "mm[Hg]")],
        }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;

        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "Raccourci", "scope": "webhook", "tile_id": "t1"})),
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
        // Webhook by URL, empty body.
        let (s, _, _) = anon
            .req("POST", &format!("/hooks/{secret}"), None, None)
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        // Webhook by header, measures by name.
        let (s, v, _) = anon
            .req("POST", "/hooks", Some(json!({"measures": {"systolique": 12.5, "Diastolique": "8,2"}, "note": "matin"})), Some(&secret))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        let m: Value = serde_json::from_str(v["measures"].as_str().unwrap()).unwrap();
        assert_eq!(m["sys"], 12.5);
        assert_eq!(m["dia"], 8.2);
        // Wrong token, unknown measure, insufficient scope.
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

        // Export token.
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

        // Import of the SQLite file by another user: everything arrives.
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
        // And the JSON import is idempotent.
        let (_, v, _) = other
            .req("POST", "/api/v1/import", Some(json_export), None)
            .await;
        assert_eq!(v["summary"]["inserted"], 0, "{url} {v}");

        // Revocation.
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
        let mut sleep = tile("sleep", "Sommeil", "1795600000000-0000-dev1");
        sleep["span"] = json!(1);
        let mut planned = event("planned", "sleep", "1795600000000-0000-dev1");
        planned["occurred_at"] = json!("2099-01-01T22:00:00.000Z");
        planned["ended_at"] = Value::Null;
        let push = json!({ "changes": {
            "tile": [sleep, tile("run", "Course", "1795600000000-0000-dev1")],
            "tile_field": [field("q", "sleep", "Qualité", "")],
            "event": [planned],
        }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "Nuit", "scope": "webhook", "tile_id": "sleep"})),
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

        // Actions are for span tiles only; plain events there are unchanged.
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
                "/api/v1/tiles/run/events",
                Some(json!({"action": "start"})),
                Some(&api),
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let (s, _, _) = anon
            .req(
                "POST",
                "/api/v1/tiles/run/events?action=bogus",
                None,
                Some(&api),
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{url}");
        let (s, _, _) = anon
            .req("POST", "/api/v1/tiles/run/events", None, Some(&api))
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        // Session users can start and stop too.
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/tiles/sleep/events?action=start",
                None,
                None,
            )
            .await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        let (s, _, _) = c
            .req("POST", "/api/v1/tiles/sleep/events?action=stop", None, None)
            .await;
        assert_eq!(s, StatusCode::OK, "{url}");

        // Every period ended: no event without an end is left behind, but the planned one.
        let (_, export, _) = c.req("GET", "/api/v1/export?format=json", None, None).await;
        let open: Vec<_> = export["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["tile_id"] == "sleep" && e["ended_at"].is_null())
            .map(|e| e["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(open, vec!["planned".to_string()], "{url}");
    }
}

#[tokio::test]
async fn webhooks_follow_their_tile() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let push =
            json!({ "changes": { "tile": [tile("t1", "Cigarette", "1795600000000-0000-dev1")] }});
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (_, v, _) = c
            .req(
                "POST",
                "/api/v1/tokens",
                Some(json!({"name": "NFC", "scope": "webhook", "tile_id": "t1"})),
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
        let mut trashed = tile("t1", "Cigarette", "1795600000001-0000-dev1");
        trashed["deleted_at"] = json!("2026-11-29T08:00:00.000Z");
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tile": [trashed] }})),
            None,
        )
        .await;
        assert_eq!(
            anon.req("POST", &hook, None, None).await.0,
            StatusCode::NOT_FOUND,
            "{url}"
        );

        // Restored: the same webhook works again.
        let restored = tile("t1", "Cigarette", "1795600000002-0000-dev1");
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tile": [restored] }})),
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
            {"id": "t1", "tbl": "tile", "updated_at": "1795600000003-0000-dev1", "device_id": "dev1"},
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
    // Passkey sign-up refused when closed.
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
    // Passkey sign-in: the challenge is generated.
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
                &rows(json!({ "tile": [tile("t1", "Spectacles", "1795600000000-0000-dev1")] })),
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
                    "acc1",
                    "feed1",
                    "Nos spectacles",
                    &events,
                    Utc::now(),
                    false,
                    0,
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
        let (s, v, _) = c
            .req("GET", "/api/v1/connectors/calendar/accounts", None, None)
            .await;
        assert_eq!(s, StatusCode::OK, "{url}");
        assert_eq!(v["accounts"], json!([]), "{url}");
        // A local address, an unreachable one: refused before anything is stored, and the
        // address (a secret) is never sent back.
        for link in [
            "http://192.168.1.4/a.ics",
            "webcal://calendar.invalid/published/2/SECRET",
        ] {
            let (s, _, raw) = c
                .req(
                    "POST",
                    "/api/v1/connectors/calendar/accounts",
                    Some(json!({ "service": "link", "url": link })),
                    None,
                )
                .await;
            assert_eq!(s, StatusCode::BAD_REQUEST, "{url} {link}");
            assert!(!String::from_utf8_lossy(&raw).contains("SECRET"), "{url}");
        }
        let (_, v, _) = c
            .req("GET", "/api/v1/connectors/calendar/accounts", None, None)
            .await;
        assert_eq!(v["accounts"], json!([]), "{url}");
        // An unknown tile is refused when linking.
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/connectors/calendar/links",
                Some(json!({ "tile_id": "nope", "account_id": "x" })),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{url}");
    }
}

#[tokio::test]
async fn every_answer_carries_security_headers() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<!doctype html>").unwrap();
    for (public, hsts) in [
        ("https://lifelog.example.org", true),
        ("http://nas.lan", false),
    ] {
        let db = tempfile::tempdir().unwrap();
        let file = FileConfig {
            database_url: Some(format!("sqlite://{}/t.db?mode=rwc", db.path().display())),
            public_url: Some(public.into()),
            static_dir: Some(dir.path().to_path_buf()),
            ..Default::default()
        };
        let app = router(
            AppState::new(Config::from_parts(file).unwrap())
                .await
                .unwrap(),
        );
        // The page, an API answer and an error all get the same set.
        for uri in ["/", "/api/v1/health", "/api/v1/me", "/auth/oidc/nope/start"] {
            let res = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            let h = res.headers();
            let csp = h["content-security-policy"].to_str().unwrap();
            for part in [
                "default-src 'self'",
                "frame-ancestors 'none'",
                "object-src 'none'",
                "base-uri 'self'",
            ] {
                assert!(csp.contains(part), "{uri}: {csp}");
            }
            assert!(!csp.contains("'unsafe-eval'"), "{csp}");
            assert_eq!(h["x-content-type-options"], "nosniff", "{uri}");
            assert_eq!(h["x-frame-options"], "DENY", "{uri}");
            assert_eq!(h["referrer-policy"], "no-referrer", "{uri}");
            assert_eq!(
                h.get("strict-transport-security").is_some(),
                hsts,
                "{public} {uri}"
            );
        }
    }
}
