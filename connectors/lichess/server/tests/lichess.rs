//! The Lichess account read over HTTPS from a fake Lichess: games, puzzles, the token, no duplicates.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::any;
use axum::Router;
use common::https::Server;
use common::*;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Seen = Arc<Mutex<Vec<(String, Option<String>)>>>;

fn game(id: &str, winner: Option<&str>, at: i64) -> String {
    json!({
        "id": id, "speed": "blitz", "variant": "standard", "createdAt": at, "lastMoveAt": at + 300_000,
        "status": if winner.is_some() { "mate" } else { "draw" }, "winner": winner,
        "players": { "white": { "user": { "id": "alex", "name": "Alex" }, "ratingDiff": 5 },
                     "black": { "user": { "id": "magnus", "name": "Magnus" }, "rating": 2800 } }
    })
    .to_string()
}

fn lichess(seen: Seen) -> Router {
    Router::new().fallback(any(move |req: Request| {
        let seen = seen.clone();
        async move {
            let auth = req.headers().get("authorization").and_then(|v| v.to_str().ok()).map(str::to_string);
            let path = req.uri().path().to_string();
            seen.lock().unwrap().push((format!("{path}?{}", req.uri().query().unwrap_or("")), auth.clone()));
            match path.as_str() {
                "/api/games/user/many" => (0..1200)
                    .map(|i| game(&format!("m{i:04}"), Some("white"), 1_795_000_000_000 + i * 1000).replace("\"id\":\"alex\"", "\"id\":\"many\""))
                    .collect::<Vec<_>>()
                    .join("\n")
                    .into_response(),
                "/api/games/user/blank" => format!(
                    "{}{}\n",
                    "\n".repeat(1200),
                    game("b1", Some("white"), 1_795_000_000_000).replace("\"id\":\"alex\"", "\"id\":\"blank\"")
                )
                .into_response(),
                "/api/games/user/alex" => format!(
                    "{}\n{}\n{}\n",
                    game("g1", Some("white"), 1_795_000_000_000),
                    game("g2", Some("black"), 1_795_000_100_000),
                    game("g3", None, 1_795_000_200_000)
                )
                .into_response(),
                "/api/puzzle/activity" if auth.as_deref() == Some("Bearer lip_secret") => format!(
                    "{}\n{}\n",
                    json!({ "date": 1_795_000_300_000i64, "win": true, "puzzle": { "id": "p1", "rating": 1700, "themes": ["fork"] } }),
                    json!({ "date": 1_795_000_400_000i64, "win": false, "puzzle": { "id": "p2", "rating": 1800, "themes": [] } })
                )
                .into_response(),
                "/api/puzzle/activity" => StatusCode::UNAUTHORIZED.into_response(),
                _ => StatusCode::NOT_FOUND.into_response(),
            }
        }
    }))
}

async fn setup() -> (Server, Seen, lifelog_server::AppState, Client) {
    let seen: Seen = Default::default();
    let server = Server::start(lichess(seen.clone())).await;
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let mut win = field("fw", "games", "Win", "%");
    win["sort_order"] = json!(0);
    let mut rating = field("fr", "games", "Rating", "");
    rating["sort_order"] = json!(1);
    let mut pwin = field("pw", "puzzles", "Success", "%");
    pwin["sort_order"] = json!(0);
    let push = json!({ "changes": {
        "tracker": [tracker("games", "Games", "1795600000000-0000-dev1"), tracker("puzzles", "Puzzles", "1795600000000-0000-dev1")],
        "tracker_field": [win, rating, pwin],
    } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (server, seen, state, c)
}

async fn settled(c: &Client) -> Value {
    for _ in 0..200 {
        let (_, v, _) = c.req("GET", "/api/v1/lichess", None, None).await;
        let a = &v["account"];
        if a["syncing"] == false && !a["last_sync_at"].is_null() {
            return a.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

async fn events(c: &Client, tracker: &str) -> Vec<Value> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut out: Vec<Value> = v["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["deleted_at"].is_null() && e["tracker_id"] == tracker)
        .cloned()
        .collect();
    out.sort_by_key(|e| e["occurred_at"].as_str().unwrap().to_string());
    out
}

fn body(server: &Server, extra: Value) -> Value {
    let mut b = json!({ "username": "alex", "url": server.url("lichess.example.org", ""), "games_tracker": "games", "lang": "fr" });
    for (k, v) in extra.as_object().unwrap() {
        b[k] = v.clone();
    }
    b
}

#[tokio::test]
async fn games_and_puzzles_become_entries_with_their_rates() {
    let (server, seen, _state, c) = setup().await;
    let (s, v, _) = c
        .req(
            "PUT",
            "/api/v1/lichess",
            Some(body(
                &server,
                json!({ "puzzles_tracker": "puzzles", "token": " lip_secret " }),
            )),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["has_token"], true);
    assert!(
        v["account"].get("secret").is_none(),
        "the token stays on the server"
    );
    let acc = settled(&c).await;
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(acc["stats"]["games"], 3);
    assert_eq!(acc["stats"]["puzzles"], 2);

    let games = events(&c, "games").await;
    assert_eq!(games.len(), 3);
    let win = |e: &Value| {
        serde_json::from_str::<Value>(e["measures"].as_str().unwrap()).unwrap()["fw"]
            .as_f64()
            .unwrap()
    };
    assert_eq!(
        games.iter().map(win).collect::<Vec<_>>(),
        vec![100.0, 0.0, 50.0]
    );
    assert_eq!(games[0]["note"], "Victoire · Blitz · contre Magnus (2800)");
    let src: Value = serde_json::from_str(games[0]["source"].as_str().unwrap()).unwrap();
    assert_eq!(
        src,
        json!({ "lichess": "game", "uid": "g1", "user": "alex" })
    );
    let puzzles = events(&c, "puzzles").await;
    assert_eq!(puzzles.len(), 2);
    assert!(puzzles[0]["note"]
        .as_str()
        .unwrap()
        .starts_with("Résolu · Problème p1"));
    // Games are asked without a token, puzzles with it.
    let seen = seen.lock().unwrap();
    assert!(seen
        .iter()
        .any(|(p, a)| p.starts_with("/api/games/user/alex?")
            && p.contains("moves=false")
            && a.as_deref() == Some("Bearer lip_secret")));
}

#[tokio::test]
async fn reading_again_adds_nothing_and_only_asks_for_what_is_new() {
    let (server, seen, _state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({}))),
        None,
    )
    .await;
    settled(&c).await;
    let before = events(&c, "games").await.len();
    let (s, ..) = c.req("POST", "/api/v1/lichess/sync", None, None).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    for _ in 0..200 {
        if seen.lock().unwrap().len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let acc = settled(&c).await;
    assert_eq!(acc["stats"]["added"], 0);
    assert_eq!(events(&c, "games").await.len(), before);
    assert!(
        seen.lock().unwrap().last().unwrap().0.contains("since="),
        "the second reading starts where the first ended"
    );
}

#[tokio::test]
async fn a_trashed_or_erased_entry_does_not_come_back() {
    let (server, _seen, _state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({}))),
        None,
    )
    .await;
    settled(&c).await;
    let games = events(&c, "games").await;
    let (trashed, erased) = (
        games[0]["id"].as_str().unwrap(),
        games[1]["id"].as_str().unwrap(),
    );
    let mut gone = games[0].clone();
    gone["deleted_at"] = json!("2026-12-08T10:00:00.000Z");
    gone["updated_at"] = json!("1999999999999-0000-dev1");
    c.req("POST", "/api/v1/changes", Some(json!({ "changes": { "event": [gone], "purge": [{ "tbl": "event", "id": erased, "updated_at": "1999999999999-0000-dev1", "device_id": "dev1" }] } })), None).await;
    c.req("POST", "/api/v1/lichess/sync", None, None).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let acc = settled(&c).await;
    assert_eq!(acc["stats"]["added"], 0);
    let live: Vec<String> = events(&c, "games")
        .await
        .iter()
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect();
    assert!(!live.contains(&trashed.to_string()) && !live.contains(&erased.to_string()));
}

#[tokio::test]
async fn mistakes_are_said() {
    let (server, _seen, _state, c) = setup().await;
    let put = |b: Value| {
        let c = &c;
        async move { c.req("PUT", "/api/v1/lichess", Some(b), None).await.0 }
    };
    assert_eq!(
        put(body(&server, json!({ "username": "a b!" }))).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        put(body(&server, json!({ "url": "http://localhost" }))).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        put(body(&server, json!({ "games_tracker": "nope" }))).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        put(body(
            &server,
            json!({ "games_tracker": "", "puzzles_tracker": "" })
        ))
        .await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        put(body(&server, json!({ "puzzles_tracker": "puzzles" }))).await,
        StatusCode::BAD_REQUEST,
        "puzzles need a token"
    );
    // An unknown name and a refused token are shown on the account.
    put(body(&server, json!({ "username": "ghost" }))).await;
    // The failure carries a code the app translates, and its French text.
    let e: Value = serde_json::from_str(settled(&c).await["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(e["code"], "lichess.unknown_user");
    assert!(e["text"].as_str().unwrap().contains("nom d'utilisateur"));
    put(body(
        &server,
        json!({ "puzzles_tracker": "puzzles", "token": "wrong" }),
    ))
    .await;
    for _ in 0..100 {
        let (_, v, _) = c.req("GET", "/api/v1/lichess", None, None).await;
        if v["account"]["last_error"]
            .as_str()
            .is_some_and(|e| e.contains("jeton"))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("a refused token was not reported");
}

#[tokio::test]
async fn the_account_can_be_forgotten_and_needs_a_session() {
    let (server, _seen, state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({}))),
        None,
    )
    .await;
    settled(&c).await;
    let (s, ..) = c.req("DELETE", "/api/v1/lichess", None, None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, v, _) = c.req("GET", "/api/v1/lichess", None, None).await;
    assert_eq!(v["account"], Value::Null);
    assert_eq!(
        c.req("DELETE", "/api/v1/lichess", None, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(events(&c, "games").await.len(), 3, "the entries stay");
    let anon = Client {
        app: c.app.clone(),
        cookie: None,
    };
    assert_eq!(
        anon.req("GET", "/api/v1/lichess", None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    drop(state);
}

#[tokio::test]
async fn deleting_a_tracker_unlinks_it_from_the_account() {
    let (server, _seen, _state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({}))),
        None,
    )
    .await;
    settled(&c).await;
    let mut gone = tracker("games", "Games", "1999999999999-0000-dev1");
    gone["deleted_at"] = json!("2026-12-08T10:00:00.000Z");
    c.req("POST", "/api/v1/changes", Some(json!({ "changes": { "tracker": [gone], "purge": [{ "tbl": "tracker", "id": "games", "updated_at": "1999999999999-0000-dev1", "device_id": "dev1" }] } })), None).await;
    let (_, v, _) = c.req("GET", "/api/v1/lichess", None, None).await;
    assert_eq!(v["account"]["games_tracker"], Value::Null);
}

#[tokio::test]
async fn a_long_history_is_read_oldest_first_in_batches() {
    let (server, seen, _state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({ "username": "many" }))),
        None,
    )
    .await;
    let acc = settled(&c).await;
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(acc["stats"]["games"], 1200);
    assert_eq!(acc["stats"]["added"], 1200);
    assert!(
        seen.lock()
            .unwrap()
            .iter()
            .any(|(p, _)| p.contains("sort=dateAsc")),
        "oldest first, so a stopped reading can resume"
    );
}

#[tokio::test]
async fn blank_lines_do_not_end_the_reading_and_an_empty_reading_keeps_the_cursor() {
    let (server, _seen, state, c) = setup().await;
    c.req(
        "PUT",
        "/api/v1/lichess",
        Some(body(&server, json!({ "username": "blank" }))),
        None,
    )
    .await;
    let acc = settled(&c).await;
    assert_eq!(
        acc["stats"]["added"], 1,
        "a game after 1200 blank lines is still read"
    );
    let cursor = |state: &lifelog_server::AppState| {
        let state = state.clone();
        async move { state.db.all_lichess_accounts().await.unwrap()[0].games_since }
    };
    let first = cursor(&state).await;
    assert_eq!(first, Some(1_795_000_000_000 - 86_400_000));
    // Nothing is new (the fake answers the same game): reading again does not push the cursor back.
    c.req("POST", "/api/v1/lichess/sync", None, None).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    settled(&c).await;
    assert_eq!(cursor(&state).await, first);
}
