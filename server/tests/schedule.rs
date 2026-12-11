//! How often the user wants each kind of source read.

mod common;

use common::*;
use serde_json::json;

#[tokio::test]
async fn a_user_sets_and_clears_how_often_a_source_is_read() {
    for (_, state) in backends().await {
        let c = login(&state).await;
        let (s, v, _) = c.req("GET", "/api/v1/schedules", None, None).await;
        assert_eq!((s.as_u16(), v["schedules"].clone()), (200u16, json!([])));
        let (s, v, _) = c
            .req(
                "PUT",
                "/api/v1/schedules/forge",
                Some(json!({ "every_min": 180 })),
                None,
            )
            .await;
        assert_eq!((s.as_u16(), v["every_min"].clone()), (200u16, json!(180)));
        c.req(
            "PUT",
            "/api/v1/schedules/steam",
            Some(json!({ "every_min": 60 })),
            None,
        )
        .await;
        // Changing it replaces it.
        c.req(
            "PUT",
            "/api/v1/schedules/forge",
            Some(json!({ "every_min": 240 })),
            None,
        )
        .await;
        let (_, v, _) = c.req("GET", "/api/v1/schedules", None, None).await;
        assert_eq!(
            v["schedules"],
            json!([{ "kind": "forge", "every_min": 240 }, { "kind": "steam", "every_min": 60 }])
        );
        // Null goes back to the connector's own interval.
        c.req(
            "PUT",
            "/api/v1/schedules/forge",
            Some(json!({ "every_min": null })),
            None,
        )
        .await;
        let (_, v, _) = c.req("GET", "/api/v1/schedules", None, None).await;
        assert_eq!(
            v["schedules"],
            json!([{ "kind": "steam", "every_min": 60 }])
        );
    }
}

#[tokio::test]
async fn schedules_are_checked_and_belong_to_their_user() {
    let state = state_with(|_| {}).await;
    let c = login(&state).await;
    for bad in [
        json!({ "every_min": 5 }),
        json!({ "every_min": 100000 }),
        json!({ "every_min": "soon" }),
    ] {
        let (s, _, _) = c
            .req("PUT", "/api/v1/schedules/forge", Some(bad), None)
            .await;
        assert_eq!(s, 400);
    }
    let (s, _, _) = c
        .req(
            "PUT",
            "/api/v1/schedules/nope",
            Some(json!({ "every_min": 60 })),
            None,
        )
        .await;
    assert_eq!(s, 404);
    let (s, _, _) = Client::anonymous(&state)
        .req("GET", "/api/v1/schedules", None, None)
        .await;
    assert_eq!(s, 401);
    c.req(
        "PUT",
        "/api/v1/schedules/calendar",
        Some(json!({ "every_min": 90 })),
        None,
    )
    .await;
    let other = login(&state).await;
    let (_, v, _) = other.req("GET", "/api/v1/schedules", None, None).await;
    assert_eq!(v["schedules"], json!([]));
}

#[tokio::test]
async fn the_owner_of_an_account_is_found_in_its_table() {
    let state = state_with(|_| {}).await;
    let user = state.db.create_user(Some("Alex")).await.unwrap();
    let acc = state
        .db
        .insert_connector_account(&user.id, "steam", "Gabe", &Default::default(), None)
        .await
        .unwrap();
    assert_eq!(
        state
            .db
            .owner_of("connector_account", &acc.id)
            .await
            .unwrap(),
        Some(user.id)
    );
    assert_eq!(
        state
            .db
            .owner_of("connector_account", "nope")
            .await
            .unwrap(),
        None
    );
}
