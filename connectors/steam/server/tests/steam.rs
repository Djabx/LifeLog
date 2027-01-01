//! Steam read through a fake Web API, with the generic accounts of `accounts.rs`: the form of the
//! manifest checked, the key kept sealed, achievements and playtime as entries, no duplicates.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::{Query, Request, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::any;
use axum::{Json, Router};
use common::contract::{self, Live, More, Subject};
use common::https::Server;
use common::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Game = (u64, &'static str, u64, i64);

#[derive(Clone)]
struct Steam {
    /// (appid, name, minutes, last played)
    games: Arc<Mutex<Vec<Game>>>,
    private: Arc<Mutex<bool>>,
    /// How many next calls to GetOwnedGames are refused with a bare 403 (Steam under load).
    flaky: Arc<Mutex<u32>>,
    calls: Arc<Mutex<Vec<String>>>,
}

async fn handle(
    State(s): State<Steam>,
    Query(q): Query<HashMap<String, String>>,
    req: Request,
) -> impl IntoResponse {
    let path = req.uri().path().to_string();
    s.calls.lock().unwrap().push(format!(
        "{path} {}",
        q.get("appid").cloned().unwrap_or_default()
    ));
    if q.get("key").map(String::as_str) != Some("KEY") {
        // What Steam says of a key it does not know.
        return (
            StatusCode::FORBIDDEN,
            "Access is denied. Retrying will not help. Please verify your <pre>key=</pre> parameter.",
        )
            .into_response();
    }
    match path.as_str() {
        "/ISteamUser/ResolveVanityURL/v1/" if q.get("vanityurl").map(String::as_str) == Some("gaben") => {
            Json(json!({ "response": { "success": 1, "steamid": "76561197960287930" } })).into_response()
        }
        "/ISteamUser/ResolveVanityURL/v1/" => Json(json!({ "response": { "success": 42 } })).into_response(),
        "/ISteamUser/GetPlayerSummaries/v2/" => {
            Json(json!({ "response": { "players": [{ "personaname": "Gabe" }] } })).into_response()
        }
        "/IPlayerService/GetOwnedGames/v1/" => {
            {
                let mut n = s.flaky.lock().unwrap();
                if *n > 0 {
                    *n -= 1;
                    return StatusCode::FORBIDDEN.into_response();
                }
            }
            if *s.private.lock().unwrap() {
                return Json(json!({ "response": { "game_count": 0 } })).into_response();
            }
            let games: Vec<Value> = s
                .games
                .lock()
                .unwrap()
                .iter()
                .map(|(id, name, min, at)| json!({ "appid": id, "name": name, "playtime_forever": min, "rtime_last_played": at }))
                .collect();
            Json(json!({ "response": { "game_count": games.len(), "games": games } })).into_response()
        }
        "/ISteamUserStats/GetPlayerAchievements/v1/" => match q.get("appid").map(String::as_str) {
            Some("777") => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            // A game whose details Steam refuses, with no word about the key.
            Some("888") => StatusCode::FORBIDDEN.into_response(),
            // A game whose stats stay private although the profile is public.
            Some("555") => (
                StatusCode::FORBIDDEN,
                r#"{"playerstats":{"error":"Profile is not public","success":false}}"#,
            )
                .into_response(),
            Some("620") => Json(json!({ "playerstats": { "success": true, "achievements": [
                { "apiname": "ACH_A", "achieved": 1, "unlocktime": 1_795_000_000, "name": "Wake up call" },
                { "apiname": "ACH_B", "achieved": 0, "unlocktime": 0, "name": "Not yet" },
                { "apiname": "ACH_C", "achieved": 1, "unlocktime": 1_795_100_000, "name": "Lab rat" }
            ] } }))
            .into_response(),
            // A game without achievements.
            _ => StatusCode::BAD_REQUEST.into_response(),
        },
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn setup() -> (Steam, lifelog_server::AppState, Client) {
    setup_on(|app| app).await
}

/// The same, with the fake Steam changed by `wrap`.
async fn setup_on(
    wrap: impl FnOnce(Router) -> Router,
) -> (Steam, lifelog_server::AppState, Client) {
    let steam = Steam {
        games: Arc::new(Mutex::new(vec![
            (620, "Portal 2", 600, 1_795_100_000),
            (70, "Half-Life", 90, 1_794_000_000),
            (999, "Never played", 0, 0),
        ])),
        private: Default::default(),
        flaky: Default::default(),
        calls: Default::default(),
    };
    let app = Router::new()
        .fallback(any(handle))
        .with_state(steam.clone());
    let server = Server::start(wrap(app)).await;
    let api = server.url("api.steampowered.com", "");
    let state = state_with_http(
        |f| {
            f.connectors
                .insert("steam".into(), [("api".into(), api)].into());
        },
        server.http.clone(),
    )
    .await;
    let c = login(&state).await;
    let mut minutes = field("fm", "play", "Minutes", "min");
    minutes["sort_order"] = json!(0);
    let push = json!({ "changes": {
        "tile": [
            tile("ach", "Achievements", "1795600000000-0000-dev1"),
            tile("play", "Playtime", "1795600000000-0000-dev1"),
        ],
        "tile_field": [minutes],
    } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    // Keep the server alive with the test.
    std::mem::forget(server);
    (steam, state, c)
}

async fn account(c: &Client) -> Value {
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/accounts",
            Some(json!({ "steamid": " gaben ", "key": " KEY " })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["account"].clone()
}

/// The account once its reading is over (`since`: the reading must be a new one).
async fn settled(c: &Client, since: Option<&str>) -> Value {
    for _ in 0..1000 {
        let (_, v, _) = c
            .req("GET", "/api/v1/connectors/steam/accounts", None, None)
            .await;
        let a = &v["accounts"][0];
        if a["syncing"] == false
            && !a["last_sync_at"].is_null()
            && a["last_sync_at"].as_str() != since
        {
            return a.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

async fn link(c: &Client, account: &str, tile: &str, settings: Value) -> Value {
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/links",
            Some(json!({ "account_id": account, "tile_id": tile, "settings": settings })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["link"].clone()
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

#[tokio::test]
async fn the_account_is_checked_with_steam_and_its_key_stays_sealed() {
    let (_steam, _state, c) = setup().await;
    let a = account(&c).await;
    // The profile name was turned into the SteamID, and the key never comes back.
    assert_eq!(a["name"], "Gabe");
    assert_eq!(a["settings"]["steamid"], "76561197960287930");
    assert_eq!(a["stored"], json!(["key"]));
    assert!(!a.to_string().contains("KEY"));

    // What the form of the manifest requires.
    for (body, why) in [
        (json!({ "steamid": "x" }), "no key"),
        (json!({ "key": "KEY" }), "no steamid"),
        (json!({ "steamid": 12, "key": "KEY" }), "wrong type"),
        (
            json!({ "steamid": "nobody-here", "key": "KEY" }),
            "unknown id",
        ),
        (json!({ "steamid": "gaben", "key": "WRONG" }), "bad key"),
    ] {
        let (s, v, _) = c
            .req(
                "POST",
                "/api/v1/connectors/steam/accounts",
                Some(body),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{why}: {v}");
    }
    let (s, _, _) = c
        .req(
            "POST",
            "/api/v1/connectors/nope/accounts",
            Some(json!({})),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = c
        .req("GET", "/api/v1/connectors/strava/accounts", None, None)
        .await;
    assert_eq!(
        s,
        StatusCode::NOT_FOUND,
        "a connector that is not served here"
    );
}

#[tokio::test]
async fn achievements_become_dated_entries_once() {
    let (steam, _state, c) = setup().await;
    let a = account(&c).await;
    // Adding the account read it once, before the link: wait for the reading the link starts.
    let first = settled(&c, None).await;
    let l = link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    assert_eq!(
        l["settings"]["what"], "achievements",
        "the manifest's default"
    );
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    assert_eq!(acc["last_error"], Value::Null);
    let evs = events(&c, "ach").await;
    assert_eq!(evs.len(), 2, "{evs:?}");
    assert_eq!(evs[0]["note"], "Portal 2 — Wake up call");
    assert_eq!(evs[1]["note"], "Portal 2 — Lab rat");
    assert!(evs[0]["occurred_at"].as_str().unwrap().starts_with("2026-"));
    let source: Value = serde_json::from_str(evs[0]["source"].as_str().unwrap()).unwrap();
    assert_eq!(
        source,
        json!({ "steam": "achievement", "uid": "620:ACH_A", "game": "Portal 2" })
    );
    // The game that never was played is not asked about.
    let asked = steam
        .calls
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.contains("GetPlayerAchievements"))
        .count();
    assert_eq!(asked, 2);

    // Reading again: nothing new, and the games not played since are not asked again.
    let (s, _, _) = c
        .req(
            "POST",
            &format!(
                "/api/v1/connectors/steam/accounts/{}/sync",
                a["id"].as_str().unwrap()
            ),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::ACCEPTED);
    settled(&c, acc["last_sync_at"].as_str()).await;
    assert_eq!(events(&c, "ach").await.len(), 2);
    let asked = steam
        .calls
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.contains("GetPlayerAchievements"))
        .count();
    assert_eq!(asked, 2);
}

#[tokio::test]
async fn playtime_starts_from_the_totals_then_adds_what_was_played_since() {
    let (steam, _state, c) = setup().await;
    let a = account(&c).await;
    let aid = a["id"].as_str().unwrap();
    let before = settled(&c, None).await;
    link(&c, aid, "play", json!({ "what": "playtime" })).await;
    let first = settled(&c, before["last_sync_at"].as_str()).await;
    // Steam has no history by day: the first reading invents nothing.
    assert!(events(&c, "play").await.is_empty());

    // 45 more minutes of Portal 2: one entry of 45 minutes, dated at the reading.
    steam.games.lock().unwrap()[0] = (620, "Portal 2", 645, 1_795_200_000);
    c.req(
        "POST",
        &format!("/api/v1/connectors/steam/accounts/{aid}/sync"),
        None,
        None,
    )
    .await;
    let second = settled(&c, first["last_sync_at"].as_str()).await;
    let evs = events(&c, "play").await;
    assert_eq!(evs.len(), 1, "{evs:?}");
    assert_eq!(evs[0]["note"], "Portal 2");
    let m: Value = serde_json::from_str(evs[0]["measures"].as_str().unwrap()).unwrap();
    assert_eq!(m["fm"], 45.0);
    let at = chrono::DateTime::parse_from_rfc3339(evs[0]["occurred_at"].as_str().unwrap())
        .unwrap()
        .timestamp();
    assert!(
        (chrono::Utc::now().timestamp() - at).abs() < 300,
        "dated at the reading, not at the launch: {evs:?}"
    );

    // Nothing played: nothing added.
    c.req(
        "POST",
        &format!("/api/v1/connectors/steam/accounts/{aid}/sync"),
        None,
        None,
    )
    .await;
    settled(&c, second["last_sync_at"].as_str()).await;
    assert_eq!(events(&c, "play").await.len(), 1);
}

#[tokio::test]
async fn settings_filter_the_games_and_follow_the_manifest() {
    let (_steam, _state, c) = setup().await;
    let a = account(&c).await;
    let aid = a["id"].as_str().unwrap();
    let first = settled(&c, None).await;
    let l = link(
        &c,
        aid,
        "play",
        json!({ "what": "playtime", "title_filter": " portal " }),
    )
    .await;
    settled(&c, first["last_sync_at"].as_str()).await;
    assert!(
        events(&c, "play").await.is_empty(),
        "first reading: totals only"
    );

    let uri = format!(
        "/api/v1/connectors/steam/links/{}/settings",
        l["id"].as_str().unwrap()
    );
    let (s, v, _) = c
        .req("PATCH", &uri, Some(json!({ "what": "nonsense" })), None)
        .await;
    assert_eq!(
        s,
        StatusCode::BAD_REQUEST,
        "a choice must be one of the manifest's: {v}"
    );
    let (s, v, _) = c
        .req("PATCH", &uri, Some(json!({ "what": "achievements" })), None)
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["link"]["settings"], json!({ "what": "achievements" }));
    // The new setting is read at once: the two achievements of Portal 2 arrive.
    for _ in 0..200 {
        if events(&c, "play").await.len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(events(&c, "play").await.len(), 2);
    let (s, _, _) = c
        .req(
            "PATCH",
            "/api/v1/connectors/steam/links/nope/settings",
            Some(json!({})),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // A link needs a tile the server knows, and an account that is the user's.
    let (s, _, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/links",
            Some(json!({ "account_id": aid, "tile_id": "ghost" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/links",
            Some(json!({ "account_id": "nope", "tile_id": "ach" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Removing a link, then the account, keeps what was brought.
    let (s, _, _) = c
        .req(
            "DELETE",
            &format!(
                "/api/v1/connectors/steam/links/{}",
                l["id"].as_str().unwrap()
            ),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (s, _, _) = c
        .req(
            "DELETE",
            &format!("/api/v1/connectors/steam/accounts/{aid}"),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, v, _) = c
        .req("GET", "/api/v1/connectors/steam/accounts", None, None)
        .await;
    assert_eq!(v["accounts"], json!([]));
    assert_eq!(events(&c, "play").await.len(), 2);
}

#[tokio::test]
async fn a_private_profile_is_said_on_the_account() {
    let (steam, _state, c) = setup().await;
    let a = account(&c).await;
    let first = settled(&c, None).await;
    *steam.private.lock().unwrap() = true;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    let err: Value = serde_json::from_str(acc["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(err["code"], "steam.private");
    assert!(events(&c, "ach").await.is_empty());
}

#[tokio::test]
async fn steam_routes_need_a_session() {
    let (_steam, state, _c) = setup().await;
    let mut anon = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", "/api/v1/connectors/steam/accounts"),
        ("POST", "/api/v1/connectors/steam/accounts"),
        ("DELETE", "/api/v1/connectors/steam/accounts/x"),
        ("POST", "/api/v1/connectors/steam/accounts/x/sync"),
        ("GET", "/api/v1/connectors/steam/links"),
        ("POST", "/api/v1/connectors/steam/links"),
        ("PATCH", "/api/v1/connectors/steam/links/x/settings"),
        ("DELETE", "/api/v1/connectors/steam/links/x"),
    ] {
        let body = (m == "POST" || m == "PATCH").then(|| json!({}));
        assert_eq!(
            anon.send(m, uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{m} {uri}"
        );
    }
}

#[tokio::test]
async fn the_key_never_shows_in_an_error() {
    // Nobody listens there: the request fails, and the address (with the key) must not be said.
    let state = state_with(|f| {
        f.connectors.insert(
            "steam".into(),
            [("api".into(), "https://api.steampowered.com:1".into())].into(),
        );
    })
    .await;
    let c = login(&state).await;
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/accounts",
            Some(json!({ "steamid": "76561197960287930", "key": "SECRETKEY" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(v["code"], "steam.unreachable");
    assert!(!v.to_string().contains("SECRETKEY"), "{v}");
}

#[tokio::test]
async fn a_game_steam_keeps_failing_on_does_not_flag_the_account() {
    let (steam, _state, c) = setup().await;
    steam
        .games
        .lock()
        .unwrap()
        .push((777, "Broken", 10, 1_795_000_000));
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    // What was readable is there, and the broken game is left quietly for the next round.
    assert_eq!(events(&c, "ach").await.len(), 2);
    assert!(acc["last_error"].is_null(), "{acc}");
}

#[tokio::test]
async fn steam_answering_5xx_for_every_game_is_said() {
    let (steam, _state, c) = setup().await;
    steam.games.lock().unwrap().clear();
    for _ in 0..3 {
        steam
            .games
            .lock()
            .unwrap()
            .push((777, "Broken", 10, 1_795_000_000));
    }
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    let err: Value = serde_json::from_str(acc["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(err["code"], "steam.http");
    // The message can name the status: nothing is left as a bare placeholder.
    assert_eq!(err["args"]["status"], 500, "{err}");
}

#[tokio::test]
async fn a_lone_broken_game_left_in_a_pass_is_not_an_outage() {
    let (steam, _state, c) = setup().await;
    steam.games.lock().unwrap().clear();
    steam
        .games
        .lock()
        .unwrap()
        .push((777, "Broken", 10, 1_795_000_000));
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    assert!(acc["last_error"].is_null(), "{acc}");
}

#[tokio::test]
async fn accounts_belong_to_their_user_and_trashed_entries_stay_out() {
    let (steam, state, c) = setup().await;
    let a = account(&c).await;
    let aid = a["id"].as_str().unwrap();
    let first = settled(&c, None).await;
    link(&c, aid, "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;

    // Somebody else sees nothing of it, and cannot touch it.
    let other = login(&state).await;
    let (_, v, _) = other
        .req("GET", "/api/v1/connectors/steam/accounts", None, None)
        .await;
    assert_eq!(v["accounts"], json!([]));
    for (m, uri) in [
        (
            "POST",
            format!("/api/v1/connectors/steam/accounts/{aid}/sync"),
        ),
        ("DELETE", format!("/api/v1/connectors/steam/accounts/{aid}")),
    ] {
        let (s, _, _) = other.req(m, &uri, None, None).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{m} {uri}");
    }
    let (s, _, _) = other
        .req(
            "POST",
            "/api/v1/connectors/steam/links",
            Some(json!({ "account_id": aid, "tile_id": "ach" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // An entry put in the trash is not brought back when the game is read again.
    let mut trashed = events(&c, "ach").await[0].clone();
    trashed["deleted_at"] = json!("2026-12-12T00:00:00.000Z");
    trashed["updated_at"] = json!("1799000000000-0000-dev1");
    c.req(
        "POST",
        "/api/v1/changes",
        Some(json!({ "changes": { "event": [trashed] } })),
        None,
    )
    .await;
    assert_eq!(events(&c, "ach").await.len(), 1);
    steam.games.lock().unwrap()[0].3 += 1;
    c.req(
        "POST",
        &format!("/api/v1/connectors/steam/accounts/{aid}/sync"),
        None,
        None,
    )
    .await;
    settled(&c, acc["last_sync_at"].as_str()).await;
    assert_eq!(events(&c, "ach").await.len(), 1);
}

#[tokio::test]
async fn a_passing_403_is_tried_again_and_the_reading_goes_on() {
    let (steam, _state, c) = setup().await;
    *steam.flaky.lock().unwrap() = 1;
    account(&c).await;
    let acc = settled(&c, None).await;
    assert!(acc["last_error"].is_null(), "{acc}");
}

#[tokio::test]
async fn a_403_that_does_not_blame_the_key_is_not_a_bad_key() {
    let (steam, _state, c) = setup().await;
    let a = account(&c).await;
    let first = settled(&c, None).await;
    *steam.flaky.lock().unwrap() = 2;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    let err: Value = serde_json::from_str(acc["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(err["code"], "steam.denied", "{err}");
    // The answer says what was denied, so the person can tell why.
    assert_eq!(err["args"]["status"], 403, "{err}");
    assert!(err["args"]["detail"].is_string(), "{err}");
    // The next reading works: nothing was blocked.
    let (s, _, _) = c
        .req(
            "POST",
            &format!(
                "/api/v1/connectors/steam/accounts/{}/sync",
                a["id"].as_str().unwrap()
            ),
            None,
            None,
        )
        .await;
    assert!(s.is_success());
    let acc = settled(&c, acc["last_sync_at"].as_str()).await;
    assert!(acc["last_error"].is_null(), "{acc}");
}

#[tokio::test]
async fn a_key_steam_blames_is_said_bad_when_checked() {
    let (_steam, _state, c) = setup().await;
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/steam/accounts",
            Some(json!({ "steamid": "gaben", "key": "WRONG" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(v["code"], "steam.bad_key");
}

#[tokio::test]
async fn a_game_steam_denies_does_not_stop_the_others() {
    let (steam, _state, c) = setup().await;
    steam
        .games
        .lock()
        .unwrap()
        .insert(0, (888, "Hidden", 10, 1_795_000_000));
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    assert_eq!(events(&c, "ach").await.len(), 2);
    let err: Value = serde_json::from_str(acc["last_error"].as_str().unwrap()).unwrap();
    assert_eq!(err["code"], "steam.denied");
}

#[tokio::test]
async fn a_game_with_private_stats_is_left_aside_without_an_error() {
    let (steam, _state, c) = setup().await;
    steam
        .games
        .lock()
        .unwrap()
        .insert(0, (555, "Private stats", 10, 1_795_000_000));
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    assert_eq!(events(&c, "ach").await.len(), 2);
    assert!(acc["last_error"].is_null(), "{acc}");
}

async fn diagnostics(c: &Client, account: &str) -> Value {
    let path = format!("/api/v1/connectors/steam/accounts/{account}/diagnostics");
    let (s, v, _) = c.req("GET", &path, None, None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

#[tokio::test]
async fn the_diagnostics_list_the_games_in_error_and_the_ones_set_aside() {
    let (steam, _state, c) = setup().await;
    {
        let mut g = steam.games.lock().unwrap();
        g.insert(0, (888, "Hidden", 10, 1_795_000_000));
        g.insert(0, (777, "Broken", 10, 1_795_000_000));
        g.insert(0, (555, "Private stats", 10, 1_795_000_000));
    }
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    settled(&c, first["last_sync_at"].as_str()).await;
    let d = diagnostics(&c, a["id"].as_str().unwrap()).await;
    let last = &d["readings"][0];
    assert_eq!(last["ok"], false, "{d}");
    let labels = |k: &str| -> Vec<String> {
        last["details"][k]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["label"].as_str().unwrap().to_string())
            .collect()
    };
    let mut in_error = labels("in_error");
    in_error.sort();
    assert_eq!(in_error, ["Broken", "Hidden"]);
    assert_eq!(labels("set_aside"), ["Private stats"]);
    assert_eq!(last["details"]["set_aside"]["total"], 1);
    assert!(last["details"]["in_error"]["items"][0]["sub"]
        .as_str()
        .unwrap()
        .starts_with("appid "));
    // Nothing in it can carry the key.
    assert!(!d.to_string().contains("KEY"), "{d}");
}

#[tokio::test]
async fn only_the_last_30_readings_are_kept_and_they_go_with_the_account() {
    let (_steam, state, c) = setup().await;
    let a = account(&c).await;
    let id = a["id"].as_str().unwrap();
    settled(&c, None).await;
    let acc = state.db.connector_account_by_id(id).await.unwrap().unwrap();
    for i in 0..35 {
        state
            .db
            .add_connector_reading(&acc, i, None, i, &json!({}))
            .await
            .unwrap();
    }
    let d = diagnostics(&c, id).await;
    assert_eq!(d["readings"].as_array().unwrap().len(), 30, "{d}");
    // Newest first.
    assert_eq!(d["readings"][0]["duration_ms"], 34);
    // Another user's account has no diagnostics.
    let (s, _, _) = c
        .req(
            "GET",
            "/api/v1/connectors/steam/accounts/nope/diagnostics",
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = c
        .req(
            "DELETE",
            &format!("/api/v1/connectors/steam/accounts/{id}"),
            None,
            None,
        )
        .await;
    assert!(s.is_success());
    let left = state.db.connector_readings(&acc.user_id, id).await.unwrap();
    assert!(
        left.is_empty(),
        "readings of a removed account must be purged"
    );
}

#[tokio::test]
async fn achievements_that_followed_a_merged_tile_are_not_read_twice() {
    let (steam, _state, c) = setup().await;
    let a = account(&c).await;
    let first = settled(&c, None).await;
    link(&c, a["id"].as_str().unwrap(), "ach", json!({})).await;
    let acc = settled(&c, first["last_sync_at"].as_str()).await;
    // The app moves the events of a merged tile with their ids, then the links.
    let mut moved = events(&c, "ach").await;
    assert_eq!(moved.len(), 2);
    for e in &mut moved {
        e["tile_id"] = json!("play");
        e["updated_at"] = json!("9000000000000-0000-dev1");
    }
    let push = json!({ "changes": { "event": moved } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let body = json!({ "target": "play", "sources": ["ach"] });
    let (s, v, _) = c
        .req("POST", "/api/v1/tiles/merge-links", Some(body), None)
        .await;
    assert_eq!((s, &v["moved"]), (StatusCode::OK, &json!(1)), "{v}");

    // The game is played again: all its achievements are asked for once more.
    {
        let mut games = steam.games.lock().unwrap();
        games[0].2 += 30;
        games[0].3 += 3_600;
    }
    let asked = steam.calls.lock().unwrap().len();
    let path = format!(
        "/api/v1/connectors/steam/accounts/{}/sync",
        a["id"].as_str().unwrap()
    );
    c.req("POST", &path, None, None).await;
    settled(&c, acc["last_sync_at"].as_str()).await;
    let calls = steam.calls.lock().unwrap()[asked..].to_vec();
    assert!(calls.iter().any(|c| c.contains("GetPlayerAchievements")));
    assert_eq!(events(&c, "play").await.len(), 2);
}

/// Steam for the rules every connector follows (`common/contract.rs`).
struct Contract(Steam, More, contract::Account);

impl Subject for Contract {
    const ID: &'static str = "steam";

    async fn start() -> (Self, Client) {
        let more = More::default();
        let (steam, _state, c) = setup_on(|app| {
            more.over(app, |req| {
                let asked = req.uri().path().contains("GetPlayerAchievements")
                    && req.uri().query().unwrap_or("").contains("appid=620");
                let got = |api: &str, name: &str, at: i64| json!({ "apiname": api, "achieved": 1, "unlocktime": at, "name": name });
                asked.then(|| {
                    Json(json!({ "playerstats": { "success": true, "achievements": [
                        got("ACH_A", "Wake up call", 1_795_000_000), got("ACH_B", "Not yet", 1_795_200_000), got("ACH_C", "Lab rat", 1_795_100_000),
                    ] } }))
                    .into_response()
                })
            })
        })
        .await;
        let form = json!({ "steamid": "gaben", "key": "KEY" });
        let account = contract::Account::add(&c, Self::ID, form).await;
        (Contract(steam, more, account), c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        self.2.link(c, tile, json!({})).await;
    }
    async fn read_again(&self, c: &Client, _tile: &str) {
        // Only a game played since is asked for its achievements, all of them.
        {
            let mut games = self.0.games.lock().unwrap();
            games[0].2 += 30;
            games[0].3 += 3_600;
        }
        self.2.sync(c).await;
    }
    fn one_more(&self) {
        self.1.on();
    }
}

impl Live for Contract {
    fn parts(&self) -> (&More, &contract::Account) {
        (&self.1, &self.2)
    }
    fn settings() -> (Value, Value) {
        (json!({ "title_filter": "nothing" }), json!({}))
    }
}

contract!(Contract, live);

#[tokio::test]
async fn playtime_goes_to_the_field_that_counts_time_in_its_unit() {
    let (steam, _state, c) = setup().await;
    let with = |id: &str, tile: &str, unit: &str, order: i64| {
        let mut f = field(id, tile, id, unit);
        f["sort_order"] = json!(order);
        f
    };
    let at = "1795600000000-0000-dev1";
    let push = json!({ "changes": {
        "tile": [tile("hours", "Hours", at), tile("km", "Distance", at)],
        "tile_field": [with("fs", "hours", "{score}", 0), with("fh", "hours", "h", 1), with("fk", "km", "km", 0)],
    } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let a = account(&c).await;
    let aid = a["id"].as_str().unwrap();
    let mut last = settled(&c, None).await;
    for tile in ["hours", "km"] {
        link(&c, aid, tile, json!({ "what": "playtime" })).await;
        last = settled(&c, last["last_sync_at"].as_str()).await;
    }
    steam.games.lock().unwrap()[0] = (620, "Portal 2", 645, 1_795_200_000);
    let path = format!("/api/v1/connectors/steam/accounts/{aid}/sync");
    c.req("POST", &path, None, None).await;
    settled(&c, last["last_sync_at"].as_str()).await;
    let hours = events(&c, "hours").await;
    assert_eq!(hours.len(), 1, "{hours:?}");
    assert_eq!(hours[0]["measures"], json!({ "fh": 0.75 }).to_string());
    // No field for a duration: the event comes, without a wrong number.
    let km = events(&c, "km").await;
    assert_eq!((km.len(), &km[0]["measures"]), (1, &Value::Null));
}
