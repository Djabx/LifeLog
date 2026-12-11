//! After counters are merged in the app, the links that fed them feed the kept counter.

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
    let data = json!({ "changes": { "tracker": [
        tracker("keep", "Keep", H), tracker("a", "A", H), tracker("b", "B", H),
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
                "/api/v1/trackers/merge-links",
                Some(json!({ "target": "keep", "sources": sources })),
                None,
            )
            .await;
        assert_eq!(s, 200, "{v}");
        v
    }

    async fn ids(&self, table: &str, tracker: &str) -> usize {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT id FROM {table} WHERE user_id = $1 AND tracker_id = $2"
        )))
        .bind(&self.uid)
        .bind(tracker)
        .fetch_all(&self.state.db.pool)
        .await
        .unwrap()
        .len()
    }

    async fn forge_account(&self) -> String {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO forge_account (id, user_id, kind, base_url, login, secret, emails, created_at) VALUES ($1, $2, 'github', 'https://x', 'me', 's', '[]', 'now')")
            .bind(&id)
            .bind(&self.uid)
            .execute(&self.state.db.pool)
            .await
            .unwrap();
        id
    }

    async fn forge_link(&self, account: &str, tracker: &str) {
        sqlx::query("INSERT INTO forge_link (id, user_id, tracker_id, account_id, emails, created_at) VALUES ($1, $2, $3, $4, '[]', 'now')")
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&self.uid)
            .bind(tracker)
            .bind(account)
            .execute(&self.state.db.pool)
            .await
            .unwrap();
    }

    async fn feed(&self, tracker: &str, hint: &str) {
        sqlx::query("INSERT INTO calendar_feed (id, user_id, tracker_id, kind, name, hint, secret, created_at) VALUES ($1, $2, $3, 'link', 'Cal', $4, 's', 'now')")
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&self.uid)
            .bind(tracker)
            .bind(hint)
            .execute(&self.state.db.pool)
            .await
            .unwrap();
    }

    async fn connector_link(&self, account: &str, tracker: &str, settings: &Map<String, Value>) {
        self.state
            .db
            .insert_connector_link(&self.uid, account, "steam", tracker, settings)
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
        // The twin stays on the trashed counter: nothing is lost.
        assert_eq!(w.ids("connector_link", "a").await, 1);
        assert_eq!(w.ids("connector_link", "b").await, 0);
        // Idempotent.
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["moved"], json!(0));
    }
}

#[tokio::test]
async fn forges_and_calendars_move_but_a_counter_never_follows_both() {
    for (_, state) in backends().await {
        let w = world(state).await;
        let acc = w.forge_account().await;
        w.forge_link(&acc, "a").await;
        w.forge_link(&acc, "keep").await;
        w.feed("b", "work").await;
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["duplicates"], json!(1));
        assert_eq!(r["skipped"], json!(1));
        assert_eq!(w.ids("forge_link", "keep").await, 1);
        // The calendar stays with the trashed counter.
        assert_eq!(w.ids("calendar_feed", "b").await, 1);
        assert_eq!(w.ids("calendar_feed", "keep").await, 0);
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
        assert_eq!(w.ids("calendar_feed", "keep").await, 2);
    }
}

#[tokio::test]
async fn lichess_counters_follow_the_kept_one() {
    for (_, state) in backends().await {
        let w = world(state).await;
        sqlx::query("INSERT INTO lichess_account (id, user_id, username, base_url, secret, games_tracker, puzzles_tracker, lang, created_at) VALUES ($2, $1, 'me', 'https://x', '', 'a', 'b', 'en', 'now')")
            .bind(&w.uid)
            .bind(uuid::Uuid::now_v7().to_string())
            .execute(&w.state.db.pool)
            .await
            .unwrap();
        let r = w.merge(&["a"]).await;
        assert_eq!(r["moved"], json!(1));
        let row = sqlx::query(
            "SELECT games_tracker, puzzles_tracker FROM lichess_account WHERE user_id = $1",
        )
        .bind(&w.uid)
        .fetch_one(&w.state.db.pool)
        .await
        .unwrap();
        use sqlx::Row as _;
        assert_eq!(row.get::<String, _>("games_tracker"), "keep");
        assert_eq!(row.get::<String, _>("puzzles_tracker"), "b");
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
            "/api/v1/trackers/merge-links",
            Some(body.clone()),
            None,
        )
        .await;
    assert_eq!(s, 401);
    let c = login(&state).await;
    let (s, _, _) = c
        .req("POST", "/api/v1/trackers/merge-links", Some(body), None)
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
        sqlx::query("INSERT INTO lichess_account (id, user_id, username, base_url, secret, games_tracker, puzzles_tracker, lang, created_at) VALUES ($2, $1, 'me', 'https://x', '', 'a', 'b', 'en', 'now')")
            .bind(&w.uid)
            .bind(uuid::Uuid::now_v7().to_string())
            .execute(&w.state.db.pool)
            .await
            .unwrap();
        let r = w.merge(&["a", "b"]).await;
        assert_eq!(r["moves"].as_array().unwrap().len(), 4);
        assert_eq!(w.ids("connector_link", "keep").await, 1);
        let (s, v, _) =
            w.c.req(
                "POST",
                "/api/v1/trackers/unmerge-links",
                Some(json!({ "target": "keep", "moves": r["moves"] })),
                None,
            )
            .await;
        assert_eq!((s.as_u16(), v["back"].clone()), (200u16, json!(4)));
        assert_eq!(w.ids("connector_link", "a").await, 1);
        assert_eq!(w.ids("calendar_feed", "b").await, 1);
        assert_eq!(w.ids("connector_link", "keep").await, 0);
        // Again: nothing is on the kept counter any more.
        let (_, v, _) =
            w.c.req(
                "POST",
                "/api/v1/trackers/unmerge-links",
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
            "/api/v1/trackers/unmerge-links",
            Some(json!({ "target": "keep", "moves": [{ "table": "tracker", "col": "id", "id": "keep", "from": "a" }] })),
            None,
        )
        .await;
    assert_eq!(v["back"], json!(0));
    assert_eq!(mine, 0);
    let (s, _, _) = Client::anonymous(&w.state)
        .req(
            "POST",
            "/api/v1/trackers/unmerge-links",
            Some(json!({ "target": "keep", "moves": [] })),
            None,
        )
        .await;
    assert_eq!(s, 401);
}

#[tokio::test]
async fn unmerging_a_lichess_account_only_touches_the_column_that_moved() {
    let state = state_with(|_| {}).await;
    let w = world(state).await;
    sqlx::query("INSERT INTO lichess_account (id, user_id, username, base_url, secret, games_tracker, puzzles_tracker, lang, created_at) VALUES ($2, $1, 'me', 'https://x', '', 'a', 'keep', 'en', 'now')")
        .bind(&w.uid)
            .bind(uuid::Uuid::now_v7().to_string())
        .execute(&w.state.db.pool)
        .await
        .unwrap();
    let r = w.merge(&["a"]).await;
    assert_eq!(r["moves"].as_array().unwrap().len(), 1);
    w.c.req(
        "POST",
        "/api/v1/trackers/unmerge-links",
        Some(json!({ "target": "keep", "moves": r["moves"] })),
        None,
    )
    .await;
    use sqlx::Row as _;
    let row = sqlx::query(
        "SELECT games_tracker, puzzles_tracker FROM lichess_account WHERE user_id = $1",
    )
    .bind(&w.uid)
    .fetch_one(&w.state.db.pool)
    .await
    .unwrap();
    assert_eq!(row.get::<String, _>("games_tracker"), "a");
    // The other column was already on the kept counter: it stays there.
    assert_eq!(row.get::<String, _>("puzzles_tracker"), "keep");
}

#[tokio::test]
async fn unmerging_does_not_send_a_link_to_a_counter_that_is_not_the_users() {
    let state = state_with(|_| {}).await;
    let w = world(state).await;
    w.feed("keep", "work").await;
    let (_, v, _) = w
        .c
        .req(
            "POST",
            "/api/v1/trackers/unmerge-links",
            Some(json!({ "target": "keep", "moves": [
                { "table": "calendar_feed", "col": "tracker_id", "id": "x", "from": "someone-elses" }
            ]})),
            None,
        )
        .await;
    assert_eq!(v["back"], json!(0));
    assert_eq!(w.ids("calendar_feed", "keep").await, 1);
}
