//! Linking the same account to the same tile with the same settings twice (a double tap in the app)
//! keeps one link.

mod common;

use common::*;
use serde_json::json;

#[tokio::test]
async fn the_same_link_asked_twice_is_one_link() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let h = "1795600000000-0000-dev1";
        c.req(
            "POST",
            "/api/v1/changes",
            Some(json!({ "changes": { "tile": [tile("t1", "Games", h), tile("t2", "Puzzles", h)] } })),
            None,
        )
        .await;
        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/connectors/lichess/accounts",
                Some(json!({ "username": "magnus" })),
                None,
            )
            .await;
        assert_eq!(s, 201, "{url} {v}");
        let account = v["account"]["id"].as_str().unwrap().to_string();
        let link = |tile: &str, what: &str| json!({ "account_id": account, "tile_id": tile, "settings": { "what": what } });
        let (s, first, _) = c
            .req(
                "POST",
                "/api/v1/connectors/lichess/links",
                Some(link("t1", "games")),
                None,
            )
            .await;
        assert_eq!(s, 201, "{url} {first}");
        let (s, again, _) = c
            .req(
                "POST",
                "/api/v1/connectors/lichess/links",
                Some(link("t1", "games")),
                None,
            )
            .await;
        assert_eq!(s, 200, "{url} {again}");
        assert_eq!(first["link"]["id"], again["link"]["id"], "{url}");
        // Another tile, or other settings, is another link.
        let (s, _, _) = c
            .req(
                "POST",
                "/api/v1/connectors/lichess/links",
                Some(link("t2", "puzzles")),
                None,
            )
            .await;
        assert_eq!(s, 201, "{url}");
        let (_, v, _) = c
            .req("GET", "/api/v1/connectors/lichess/accounts", None, None)
            .await;
        assert_eq!(
            v["accounts"][0]["links"].as_array().unwrap().len(),
            2,
            "{url}"
        );
    }
}
