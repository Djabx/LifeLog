//! Limits on callers the server does not know: sign-in endpoints and unknown webhook tokens are
//! counted per address, and the address is the connection's (or a trusted proxy's forwarded one).

mod common;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use common::*;
use lifelog_server::{router, AppState};
use serde_json::json;
use tower::ServiceExt;

/// One request, as if it came from `peer`, with an `X-Forwarded-For` when given.
async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    peer: &str,
    forwarded: Option<&str>,
) -> StatusCode {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(f) = forwarded {
        b = b.header("x-forwarded-for", f);
    }
    let mut req = b.body(Body::empty()).unwrap();
    req.extensions_mut().insert(ConnectInfo(
        format!("{peer}:50000")
            .parse::<std::net::SocketAddr>()
            .unwrap(),
    ));
    app.clone().oneshot(req).await.unwrap().status()
}

const START: &str = "/auth/passkey/login/start";

#[tokio::test]
async fn sign_in_calls_are_limited_per_address() {
    let state = state_with(|_| {}).await;
    let app = router(state);
    for _ in 0..30 {
        assert_eq!(
            call(&app, "POST", START, "198.51.100.1", None).await,
            StatusCode::OK
        );
    }
    assert_eq!(
        call(&app, "POST", START, "198.51.100.1", None).await,
        StatusCode::TOO_MANY_REQUESTS
    );
    // Other endpoints of the group share the quota, other addresses have their own.
    assert_eq!(
        call(&app, "GET", "/auth/oidc/nope/start", "198.51.100.1", None).await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        call(&app, "POST", START, "198.51.100.2", None).await,
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_forwarded_address_is_believed_only_from_a_trusted_proxy() {
    let state = state_with(|_| {}).await;
    let app = router(state);
    // The proxy on this machine says who called: each caller has a quota of their own, and a
    // forged first entry does not help (the last non-proxy entry counts).
    for _ in 0..30 {
        let s = call(
            &app,
            "POST",
            START,
            "127.0.0.1",
            Some("1.2.3.4, 203.0.113.7"),
        )
        .await;
        assert_eq!(s, StatusCode::OK);
    }
    let s = call(
        &app,
        "POST",
        START,
        "127.0.0.1",
        Some("9.9.9.9, 203.0.113.7"),
    )
    .await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        call(&app, "POST", START, "127.0.0.1", Some("203.0.113.8")).await,
        StatusCode::OK
    );
    // Someone else's header is only text: the connection's address counts.
    for _ in 0..30 {
        call(&app, "POST", START, "198.51.100.9", Some("203.0.113.50")).await;
    }
    assert_eq!(
        call(&app, "POST", START, "198.51.100.9", Some("203.0.113.51")).await,
        StatusCode::TOO_MANY_REQUESTS
    );
}

#[tokio::test]
async fn proxies_are_configurable() {
    let state = state_with(|f| f.trusted_proxies = Some(vec!["10.0.0.2".into()])).await;
    let app = router(state);
    for _ in 0..30 {
        call(&app, "POST", START, "10.0.0.2", Some("203.0.113.7")).await;
    }
    assert_eq!(
        call(&app, "POST", START, "10.0.0.2", Some("203.0.113.7")).await,
        StatusCode::TOO_MANY_REQUESTS
    );
    // 127.0.0.1 is no longer a proxy here: its header is ignored.
    assert_eq!(
        call(&app, "POST", START, "127.0.0.1", Some("203.0.113.7")).await,
        StatusCode::OK
    );
    let bad = lifelog_server::config::Config::from_parts(lifelog_server::config::FileConfig {
        trusted_proxies: Some(vec!["not an address".into()]),
        ..Default::default()
    });
    assert!(bad.is_err());
}

#[tokio::test]
async fn unknown_webhook_tokens_are_counted_but_good_calls_are_not() {
    let state: AppState = state_with(|_| {}).await;
    let c = login(&state).await;
    let push = json!({ "changes": { "tile": [tile("t1", "Run", "1795600000000-0000-dev1")] }});
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let (_, v, _) = c
        .req(
            "POST",
            "/api/v1/tokens",
            Some(json!({"name": "x", "scope": "webhook", "tile_id": "t1"})),
            None,
        )
        .await;
    let secret = v["secret"].as_str().unwrap().to_string();
    let app = router(state);
    // A good token can be used far more than 20 times a minute from one address (the token's own
    // quota, 60, applies).
    for _ in 0..30 {
        let s = call(
            &app,
            "POST",
            &format!("/hooks/{secret}"),
            "198.51.100.1",
            None,
        )
        .await;
        assert_eq!(s, StatusCode::CREATED);
    }
    // Guessing is cut after 20 misses.
    for i in 0..20 {
        let s = call(
            &app,
            "POST",
            &format!("/hooks/lt_guess{i}"),
            "198.51.100.1",
            None,
        )
        .await;
        assert_eq!(s, StatusCode::NOT_FOUND);
    }
    let s = call(&app, "POST", "/hooks/lt_guess", "198.51.100.1", None).await;
    assert_eq!(s, StatusCode::TOO_MANY_REQUESTS);
    // Another address is not affected.
    let s = call(&app, "POST", "/hooks/lt_guess", "198.51.100.2", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}
