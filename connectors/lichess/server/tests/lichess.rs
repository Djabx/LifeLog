//! The Lichess account read over HTTPS from a fake Lichess: games, puzzles, the token, no duplicates.
//! An account and one link per stream (games, puzzles), through the generic connector routes.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::any;
use axum::Router;
use common::contract::{self, Live, More, Subject};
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
    setup_on(|app| app).await
}

/// The same, with the fake Lichess changed by `wrap`.
async fn setup_on(
    wrap: impl FnOnce(Router) -> Router,
) -> (Server, Seen, lifelog_server::AppState, Client) {
    let seen: Seen = Default::default();
    let server = Server::start(wrap(lichess(seen.clone()))).await;
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let mut win = field("fw", "games", "Win", "%");
    win["sort_order"] = json!(0);
    let mut rating = field("fr", "games", "Rating", "");
    rating["sort_order"] = json!(1);
    let mut pwin = field("pw", "puzzles", "Success", "%");
    pwin["sort_order"] = json!(0);
    let push = json!({ "changes": {
        "tile": [tile("games", "Games", "1795600000000-0000-dev1"), tile("puzzles", "Puzzles", "1795600000000-0000-dev1")],
        "tile_field": [win, rating, pwin],
    } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (server, seen, state, c)
}

const ACCOUNTS: &str = "/api/v1/connectors/lichess/accounts";
const LINKS: &str = "/api/v1/connectors/lichess/links";

async fn account(c: &Client) -> Value {
    let (_, v, _) = c.req("GET", ACCOUNTS, None, None).await;
    v["accounts"][0].clone()
}

async fn settled(c: &Client) -> Value {
    for _ in 0..200 {
        let a = account(c).await;
        let links = a["links"].as_array().map_or(0, Vec::len);
        // A reading that started before the last link was added does not count.
        if a["syncing"] == false
            && !a["last_sync_at"].is_null()
            && (a["stats"]["links"] == links || !a["last_error"].is_null())
        {
            return a;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

async fn events(c: &Client, tile: &str) -> Vec<Value> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut out: Vec<Value> = v["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["deleted_at"].is_null() && e["tile_id"] == tile)
        .cloned()
        .collect();
    out.sort_by_key(|e| e["occurred_at"].as_str().unwrap().to_string());
    out
}

fn body(server: &Server, extra: Value) -> Value {
    let mut b =
        json!({ "username": "alex", "url": server.url("lichess.example.org", ""), "lang": "fr" });
    for (k, v) in extra.as_object().unwrap() {
        b[k] = v.clone();
    }
    b
}

/// Adds the account (its form) and returns its id; nothing feeds a tile until a stream is linked.
async fn add(c: &Client, server: &Server, extra: Value) -> (StatusCode, Value) {
    let (s, v, _) = c
        .req("POST", ACCOUNTS, Some(body(server, extra)), None)
        .await;
    (s, v)
}

async fn link(c: &Client, account: &str, tile: &str, what: &str) -> StatusCode {
    c.req(
        "POST",
        LINKS,
        Some(json!({ "account_id": account, "tile_id": tile, "settings": { "what": what } })),
        None,
    )
    .await
    .0
}

/// An account with its games linked to the `games` tile.
async fn with_games(server: &Server, c: &Client, extra: Value) -> String {
    let (s, v) = add(c, server, extra).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let id = v["account"]["id"].as_str().unwrap().to_string();
    // Adding an account reads it once: let that reading end, so the one the link starts is the
    // only one that sees the games (a slower database could otherwise show either).
    settled(c).await;
    assert_eq!(link(c, &id, "games", "games").await, StatusCode::CREATED);
    id
}

#[tokio::test]
async fn games_and_puzzles_become_events_with_their_rates() {
    let (server, seen, _state, c) = setup().await;
    let (s, v) = add(&c, &server, json!({ "token": " lip_secret " })).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["account"]["name"], "alex");
    assert_eq!(v["account"]["stored"], json!(["token"]));
    assert!(
        !v["account"].to_string().contains("lip_secret"),
        "the token stays on the server"
    );
    let id = v["account"]["id"].as_str().unwrap().to_string();
    settled(&c).await;
    assert_eq!(link(&c, &id, "games", "games").await, StatusCode::CREATED);
    assert_eq!(
        link(&c, &id, "puzzles", "puzzles").await,
        StatusCode::CREATED
    );
    let acc = settled(&c).await;
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(acc["stats"]["games"], 3);
    assert_eq!(acc["stats"]["puzzles"], 2);
    // The diagnostic panel lists what each link read.
    let (_, d, _) = c
        .req("GET", &format!("{ACCOUNTS}/{id}/diagnostics"), None, None)
        .await;
    let feeds: Vec<(String, String)> = d["readings"][0]["details"]["feeds"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["label"].to_string(), i["sub"].to_string()))
        .collect();
    assert_eq!(feeds.len(), 2, "{d}");
    assert!(
        feeds.contains(&("\"games\"".into(), "\"3 seen · +0\"".into())),
        "{feeds:?}"
    );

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
    // The token goes with every request when there is one.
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
    let id = with_games(&server, &c, json!({})).await;
    settled(&c).await;
    let before = events(&c, "games").await.len();
    let (s, ..) = c
        .req("POST", &format!("{ACCOUNTS}/{id}/sync"), None, None)
        .await;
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
async fn a_trashed_or_erased_event_does_not_come_back() {
    let (server, _seen, _state, c) = setup().await;
    let id = with_games(&server, &c, json!({})).await;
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
    c.req("POST", &format!("{ACCOUNTS}/{id}/sync"), None, None)
        .await;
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
    let post = |b: Value| {
        let c = &c;
        async move { c.req("POST", ACCOUNTS, Some(b), None).await.0 }
    };
    assert_eq!(
        post(body(&server, json!({ "username": "a b!" }))).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(body(&server, json!({ "url": "http://localhost" }))).await,
        StatusCode::BAD_REQUEST
    );
    let (s, v) = add(&c, &server, json!({})).await;
    assert_eq!(s, StatusCode::CREATED);
    let id = v["account"]["id"].as_str().unwrap();
    assert_eq!(
        link(&c, id, "nope", "games").await,
        StatusCode::BAD_REQUEST,
        "an unknown tile"
    );
    // Puzzles without a token are said when they are read.
    assert_eq!(
        link(&c, id, "puzzles", "puzzles").await,
        StatusCode::CREATED
    );
    let e: Value = serde_json::from_str(settled(&c).await["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(e["code"], "lichess.puzzles_need_token");
}

#[tokio::test]
async fn an_unknown_name_and_a_refused_token_are_shown_on_the_account() {
    let (server, _seen, _state, c) = setup().await;
    with_games(&server, &c, json!({ "username": "ghost" })).await;
    // The failure carries a code the app translates, and its text.
    let e: Value = serde_json::from_str(settled(&c).await["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(e["code"], "lichess.unknown_user");
    let (_, accs, _) = c.req("GET", ACCOUNTS, None, None).await;
    let id = accs["accounts"][0]["id"].as_str().unwrap().to_string();
    let (_, d, _) = c
        .req("GET", &format!("{ACCOUNTS}/{id}/diagnostics"), None, None)
        .await;
    assert_eq!(
        d["readings"][0]["details"]["in_error"]["items"][0]["label"], "games",
        "{d}"
    );
    let (s, v) = add(&c, &server, json!({ "token": "wrong" })).await;
    assert_eq!(s, StatusCode::CREATED);
    let id = v["account"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        link(&c, &id, "puzzles", "puzzles").await,
        StatusCode::CREATED
    );
    for _ in 0..100 {
        let (_, v, _) = c.req("GET", ACCOUNTS, None, None).await;
        let accounts = v["accounts"].as_array().unwrap();
        let mine = accounts.iter().find(|a| a["id"] == id.as_str()).unwrap();
        if mine["last_error"]
            .as_str()
            .is_some_and(|e| e.contains("lichess.token_refused"))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("a refused token was not reported");
}

#[tokio::test]
async fn the_account_can_be_forgotten_and_needs_a_session() {
    let (server, _seen, _state, c) = setup().await;
    let id = with_games(&server, &c, json!({})).await;
    settled(&c).await;
    let (s, ..) = c
        .req("DELETE", &format!("{ACCOUNTS}/{id}"), None, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(account(&c).await, Value::Null);
    assert_eq!(
        c.req("DELETE", &format!("{ACCOUNTS}/{id}"), None, None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(events(&c, "games").await.len(), 3, "the events stay");
    let anon = Client {
        app: c.app.clone(),
        cookie: None,
    };
    assert_eq!(
        anon.req("GET", ACCOUNTS, None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn erasing_a_tile_for_good_unlinks_it_from_the_account() {
    let (server, _seen, _state, c) = setup().await;
    with_games(&server, &c, json!({})).await;
    settled(&c).await;
    let mut gone = tile("games", "Games", "1999999999999-0000-dev1");
    gone["deleted_at"] = json!("2026-12-08T10:00:00.000Z");
    c.req("POST", "/api/v1/changes", Some(json!({ "changes": { "tile": [gone], "purge": [{ "tbl": "tile", "id": "games", "updated_at": "1999999999999-0000-dev1", "device_id": "dev1" }] } })), None).await;
    let (_, v, _) = c.req("GET", LINKS, None, None).await;
    assert_eq!(v["links"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn a_long_history_is_read_oldest_first_in_batches() {
    let (server, seen, _state, c) = setup().await;
    with_games(&server, &c, json!({ "username": "many" })).await;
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
    let id = with_games(&server, &c, json!({ "username": "blank" })).await;
    let acc = settled(&c).await;
    assert_eq!(
        acc["stats"]["added"], 1,
        "a game after 1200 blank lines is still read"
    );
    let cursor = |state: &lifelog_server::AppState, id: &str| {
        let (state, id) = (state.clone(), id.to_string());
        async move {
            state.db.connector_links_of(&id).await.unwrap()[0]
                .state
                .get("since")
                .and_then(Value::as_i64)
        }
    };
    let first = cursor(&state, &id).await;
    assert_eq!(first, Some(1_795_000_000_000 - 86_400_000));
    // Nothing is new (the fake answers the same game): reading again does not push the cursor back.
    c.req("POST", &format!("{ACCOUNTS}/{id}/sync"), None, None)
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    settled(&c).await;
    assert_eq!(cursor(&state, &id).await, first);
}

/// The first reading brings the past and calls no webhook; when it found nothing, the first game
/// played afterwards does.
#[tokio::test]
async fn the_first_game_after_an_empty_reading_calls_the_webhooks() {
    let more = More::default();
    let (server, _seen, state, c) = setup_on(|app| {
        let first = more.over(app, |req| {
            (req.uri().path() == "/api/games/user/fresh").then(|| {
                game("f1", Some("white"), 1_795_000_000_000)
                    .replace("\"id\":\"alex\"", "\"id\":\"fresh\"")
                    .into_response()
            })
        });
        Router::new()
            .route("/hook", any(|| async { StatusCode::OK }))
            .fallback(any(move |req: Request| {
                let app = first.clone();
                async move {
                    use tower::ServiceExt;
                    let fresh = req.uri().path() == "/api/games/user/fresh";
                    let res = app.oneshot(req).await.unwrap();
                    // A player without games yet: an empty answer.
                    if fresh && res.status() == StatusCode::NOT_FOUND {
                        return "".into_response();
                    }
                    res
                }
            }))
    })
    .await;
    let hook = json!({ "tile_id": "games", "url": server.url("lichess.example.org", "/hook"), "events": ["event.created"] });
    let (s, v, _) = c.req("POST", "/api/v1/outhooks", Some(hook), None).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let called = || async {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(DISTINCT event_id) FROM out_delivery WHERE event_id IN (SELECT id FROM event WHERE tile_id = 'games')")
            .fetch_one(&state.db.pool)
            .await
            .unwrap()
    };
    let id = with_games(&server, &c, json!({ "username": "fresh" })).await;
    settled(&c).await;
    assert_eq!((events(&c, "games").await.len(), called().await), (0, 0));
    more.on();
    c.req("POST", &format!("{ACCOUNTS}/{id}/sync"), None, None)
        .await;
    for _ in 0..200 {
        if !events(&c, "games").await.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    settled(&c).await;
    assert_eq!((events(&c, "games").await.len(), called().await), (1, 1));
}

#[tokio::test]
async fn changing_the_settings_of_a_link_keeps_its_cursor() {
    let (server, _seen, state, c) = setup().await;
    let id = with_games(&server, &c, json!({ "username": "blank" })).await;
    settled(&c).await;
    let link = state.db.connector_links_of(&id).await.unwrap().remove(0);
    let before = link.state.clone();
    assert!(before["since"].is_i64());
    let (s, _, _) = c
        .req(
            "PATCH",
            &format!("{LINKS}/{}/settings", link.id),
            Some(json!({ "what": "games" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        state.db.connector_links_of(&id).await.unwrap()[0].state["since"],
        before["since"]
    );
}

#[tokio::test]
async fn games_that_followed_a_merged_tile_are_not_read_twice() {
    let (server, _seen, _state, c) = setup().await;
    let id = with_games(&server, &c, json!({})).await;
    let first = settled(&c).await;
    let mut moved = events(&c, "games").await;
    assert_eq!(moved.len(), 3);
    // The app moves the events of a merged tile with their ids, then the links.
    for e in &mut moved {
        e["tile_id"] = json!("puzzles");
        e["updated_at"] = json!("9000000000000-0000-dev1");
    }
    let push = json!({ "changes": { "event": moved } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let body = json!({ "target": "puzzles", "sources": ["games"] });
    let (s, v, _) = c
        .req("POST", "/api/v1/tiles/merge-links", Some(body), None)
        .await;
    assert_eq!((s, &v["moved"]), (StatusCode::OK, &json!(1)), "{v}");

    // This Lichess gives every game again, whatever the date it is asked from.
    c.req("POST", &format!("{ACCOUNTS}/{id}/sync"), None, None)
        .await;
    let mut acc = settled(&c).await;
    for _ in 0..200 {
        if acc["last_sync_at"] != first["last_sync_at"] {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        acc = settled(&c).await;
    }
    assert_ne!(acc["last_sync_at"], first["last_sync_at"]);
    assert_eq!(
        (&acc["stats"]["games"], &acc["stats"]["added"]),
        (&json!(3), &json!(0)),
        "{acc}"
    );
    assert_eq!(events(&c, "puzzles").await.len(), 3);
}

/// Lichess for the rules every connector follows (`common/contract.rs`).
struct Contract {
    more: More,
    account: contract::Account,
    _server: Server,
}

impl Subject for Contract {
    const ID: &'static str = "lichess";

    async fn start() -> (Self, Client) {
        let more = More::default();
        let (server, _seen, _state, c) = setup_on(|app| {
            more.over(app, |req| {
                (req.uri().path() == "/api/games/user/alex").then(|| {
                    [Some("white"), Some("black"), None, Some("white")]
                        .into_iter()
                        .zip(0..)
                        .map(|(winner, i)| {
                            game(
                                &format!("g{}", i + 1),
                                winner,
                                1_795_000_000_000 + i * 100_000,
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n")
                        .into_response()
                })
            })
        })
        .await;
        let account = contract::Account::add(
            &c,
            Self::ID,
            body(&server, json!({ "token": "lip_secret" })),
        )
        .await;
        let s = Contract {
            more,
            account,
            _server: server,
        };
        (s, c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        self.account.link(c, tile, json!({ "what": "games" })).await;
    }
    async fn read_again(&self, c: &Client, _tile: &str) {
        // This Lichess gives every game, whatever the date it is asked from.
        self.account.sync(c).await;
    }
    fn one_more(&self) {
        self.more.on();
    }
}

impl Live for Contract {
    fn parts(&self) -> (&More, &contract::Account) {
        (&self.more, &self.account)
    }
    fn settings() -> (Value, Value) {
        (json!({ "what": "puzzles" }), json!({ "what": "games" }))
    }
}

contract!(Contract, live);

#[tokio::test]
async fn values_follow_the_units_of_the_tile() {
    let (server, _seen, _state, c) = setup().await;
    let fields: Vec<Value> = ["km", "", "%", "h"]
        .iter()
        .enumerate()
        .map(|(i, unit)| {
            let mut f = field(&format!("f{i}"), "board", "x", unit);
            f["sort_order"] = json!(i);
            f
        })
        .collect();
    let push = json!({ "changes": {
        "tile": [tile("board", "Board games", "1795600000000-0000-dev1")], "tile_field": fields,
    } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let (_, v) = add(&c, &server, json!({})).await;
    let id = v["account"]["id"].as_str().unwrap().to_string();
    settled(&c).await;
    assert_eq!(link(&c, &id, "board", "games").await, StatusCode::CREATED);
    settled(&c).await;
    let games = events(&c, "board").await;
    let m: Value = serde_json::from_str(games[0]["measures"].as_str().unwrap()).unwrap();
    // A rate is no distance, and the five minutes of the game are counted in hours.
    assert_eq!(m, json!({ "f1": 5.0, "f3": 0.083333 }));
}
