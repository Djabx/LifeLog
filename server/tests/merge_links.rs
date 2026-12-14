//! After tiles are merged in the app, the links that fed them feed the kept tile.

mod common;

use common::*;
use lifelog_server::AppState;
use serde_json::{json, Map, Value};

const H: &str = "1795600000000-0000-dev1";

struct World {
    state: AppState,
    c: Client,
    uid: String,
}

async fn world(state: AppState) -> World {
    let c = login(&state).await;
    let data = json!({ "changes": { "tile": [
        tile("keep", "Keep", H), tile("a", "A", H), tile("b", "B", H),
    ] }});
    c.req("POST", "/api/v1/changes", Some(data), None).await;
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap().to_string();
    World { state, c, uid }
}

impl World {
    async fn merge(&self, sources: &[&str]) -> Value {
        let (s, v, _) = self
            .c
            .req(
                "POST",
                "/api/v1/tiles/merge-links",
                Some(json!({ "target": "keep", "sources": sources })),
                None,
            )
            .await;
        assert_eq!(s, 200, "{v}");
        v
    }

    /// Links of a tile; "calendar_link" counts the calendar ones, "connector_link" the others.
    async fn ids(&self, table: &str, tile: &str) -> usize {
        let (table, filter) = match table {
            "calendar_link" => ("connector_link", "connector = 'calendar'"),
            "connector_link" => ("connector_link", "connector <> 'calendar'"),
            t => (t, "1 = 1"),
        };
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT id FROM {table} WHERE user_id = $1 AND tile_id = $2 AND {filter}"
        )))
        .bind(&self.uid)
        .bind(tile)
        .fetch_all(&self.state.db.pool)
        .await
        .unwrap()
        .len()
    }

    async fn forge_account(&self) -> String {
        self.state
            .db
            .insert_connector_account(&self.uid, "forge", "GitHub · me", &Map::new(), None)
            .await
            .unwrap()
            .id
    }

    async fn forge_link(&self, account: &str, tile: &str) {
        self.state
            .db
            .insert_connector_link(&self.uid, account, "forge", tile, &Map::new())
            .await
            .unwrap();
    }

    /// A calendar link that follows the calendar named `hint` of a CalDAV account.
    async fn feed(&self, tile: &str, hint: &str) {
        let db = &self.state.db;
        let known = sqlx::query(
            "SELECT id FROM connector_account WHERE user_id = $1 AND connector = 'calendar'",
        )
        .bind(&self.uid)
        .fetch_optional(&db.pool)
        .await
        .unwrap();
        let account = match known {
            Some(r) => sqlx::Row::get::<String, _>(&r, "id"),
            None => {
                db.insert_connector_account(&self.uid, "calendar", "Cal", &Map::new(), None)
                    .await
                    .unwrap()
                    .id
            }
        };
        let mut settings = Map::new();
        settings.insert("calendar".into(), json!(hint));
        db.insert_connector_link(&self.uid, &account, "calendar", tile, &settings)
            .await
            .unwrap();
    }

    async fn connector_link(&self, account: &str, tile: &str, settings: &Map<String, Value>) {
        self.state
            .db
            .insert_connector_link(&self.uid, account, "steam", tile, settings)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn connector_links_move_without_doubling_the_same_stream() {
    for (_, state) in backends().await {
        let w = world(state).await;
        let none = Map::new();
        let acc = w
            .state
            .db
            .insert_connector_account(&w.uid, "steam", "Gabe", &none, None)
            .await
            .unwrap();
        let mut play = Map::new();
        play.insert("what".into(), json!("playtime"));
        let mut ach = Map::new();
        ach.insert("what".into(), json!("achievements"));
        w.connector_link(&acc.id, "keep", &play).await;
        w.connector_link(&acc.id, "a", &play).await;
        w.connector_link(&acc.id, "b", &ach).await;
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(
            (r["moved"].clone(), r["duplicates"].clone()),
            (json!(1), json!(1))
        );
        assert_eq!(w.ids("connector_link", "keep").await, 2);
        // The twin stays on the trashed tile: nothing is lost.
        assert_eq!(w.ids("connector_link", "a").await, 1);
        assert_eq!(w.ids("connector_link", "b").await, 0);
        // Idempotent.
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["moved"], json!(0));
    }
}

#[tokio::test]
async fn forges_and_calendars_move_but_a_tile_never_follows_both() {
    for (_, state) in backends().await {
        let w = world(state).await;
        let acc = w.forge_account().await;
        w.forge_link(&acc, "a").await;
        w.forge_link(&acc, "keep").await;
        w.feed("b", "work").await;
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["duplicates"], json!(1));
        assert_eq!(r["skipped"], json!(1));
        assert_eq!(w.ids("connector_link", "keep").await, 1);
        // The calendar stays with the trashed tile.
        assert_eq!(w.ids("calendar_link", "b").await, 1);
        assert_eq!(w.ids("calendar_link", "keep").await, 0);
    }
}

#[tokio::test]
async fn between_two_kinds_that_exclude_each_other_the_first_by_priority_moves() {
    for (_, state) in backends().await {
        let w = world(state).await;
        let acc = w.forge_account().await;
        // A malformed tile fed by both: the forge (priority 10) goes before the calendar (70).
        w.feed("a", "work").await;
        w.forge_link(&acc, "a").await;
        let r = w.merge(&["a"]).await;
        assert_eq!(
            (r["moved"].clone(), r["skipped"].clone()),
            (json!(1), json!(1))
        );
        assert_eq!(w.ids("connector_link", "keep").await, 1);
        assert_eq!(w.ids("calendar_link", "a").await, 1);
        // A kept tile already fed by both takes neither kind again.
        w.feed("keep", "home").await;
        w.forge_link(&acc, "b").await;
        w.feed("b", "work").await;
        let r = w.merge(&["b"]).await;
        // The forge link is the one already there; the calendar is another kind.
        assert_eq!(
            (
                r["moved"].clone(),
                r["duplicates"].clone(),
                r["skipped"].clone()
            ),
            (json!(0), json!(1), json!(1))
        );
    }
}

#[tokio::test]
async fn calendars_move_and_the_same_calendar_is_not_doubled() {
    for (_, state) in backends().await {
        let w = world(state).await;
        w.feed("keep", "work").await;
        w.feed("a", "work").await;
        w.feed("b", "home").await;
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(
            (r["moved"].clone(), r["duplicates"].clone()),
            (json!(1), json!(1))
        );
        assert_eq!(w.ids("calendar_link", "keep").await, 2);
    }
}

#[tokio::test]
async fn merging_needs_a_session_and_a_known_target() {
    let state = state_with(|_| {}).await;
    let anon = Client::anonymous(&state);
    let body = json!({ "target": "keep", "sources": ["a"] });
    let (s, _, _) = anon
        .req(
            "POST",
            "/api/v1/tiles/merge-links",
            Some(body.clone()),
            None,
        )
        .await;
    assert_eq!(s, 401);
    let c = login(&state).await;
    let (s, _, _) = c
        .req("POST", "/api/v1/tiles/merge-links", Some(body), None)
        .await;
    assert_eq!(s, 400);
}

#[tokio::test]
async fn unmerging_puts_the_moved_links_back() {
    for (_, state) in backends().await {
        let w = world(state).await;
        let none = Map::new();
        let acc = w
            .state
            .db
            .insert_connector_account(&w.uid, "steam", "Gabe", &none, None)
            .await
            .unwrap();
        w.connector_link(&acc.id, "a", &none).await;
        w.feed("b", "work").await;
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["moves"].as_array().unwrap().len(), 2);
        assert_eq!(w.ids("connector_link", "keep").await, 1);
        let (s, v, _) =
            w.c.req(
                "POST",
                "/api/v1/tiles/unmerge-links",
                Some(json!({ "target": "keep", "moves": r["moves"] })),
                None,
            )
            .await;
        assert_eq!((s.as_u16(), v["back"].clone()), (200u16, json!(2)));
        assert_eq!(w.ids("connector_link", "a").await, 1);
        assert_eq!(w.ids("calendar_link", "b").await, 1);
        assert_eq!(w.ids("connector_link", "keep").await, 0);
        // Again: nothing is on the kept tile any more.
        let (_, v, _) =
            w.c.req(
                "POST",
                "/api/v1/tiles/unmerge-links",
                Some(json!({ "target": "keep", "moves": r["moves"] })),
                None,
            )
            .await;
        assert_eq!(v["back"], json!(0));
    }
}

#[tokio::test]
async fn unmerging_ignores_tables_it_does_not_know_and_other_users() {
    let state = state_with(|_| {}).await;
    let w = world(state).await;
    let mine = w.ids("connector_link", "keep").await;
    let (_, v, _) = w
        .c
        .req(
            "POST",
            "/api/v1/tiles/unmerge-links",
            Some(json!({ "target": "keep", "moves": [{ "table": "tile", "col": "id", "id": "keep", "from": "a" }] })),
            None,
        )
        .await;
    assert_eq!(v["back"], json!(0));
    assert_eq!(mine, 0);
    let (s, _, _) = Client::anonymous(&w.state)
        .req(
            "POST",
            "/api/v1/tiles/unmerge-links",
            Some(json!({ "target": "keep", "moves": [] })),
            None,
        )
        .await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn unmerging_does_not_send_a_link_to_a_tile_that_is_not_the_users() {
    let state = state_with(|_| {}).await;
    let w = world(state).await;
    w.feed("keep", "work").await;
    let (_, v, _) =
        w.c.req(
            "POST",
            "/api/v1/tiles/unmerge-links",
            Some(json!({ "target": "keep", "moves": [
                { "table": "calendar_feed_gone", "col": "tile_id", "id": "x", "from": "someone-elses" }
            ]})),
            None,
        )
        .await;
    assert_eq!(v["back"], json!(0));
    assert_eq!(w.ids("calendar_link", "keep").await, 1);
}
