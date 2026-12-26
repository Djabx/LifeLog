//! Garmin read through a fake Personal API: the key exchanged and kept sealed, the history paged
//! into events of the right tiles, the traces attached, duplicates and failures.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::{Query, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use common::contract::{self, Live, More, Subject};
use common::https::Server;
use common::*;
use lifelog_server::config::{FileConfig, Size};
use lifelog_server::garmin::event_id;
use lifelog_server::AppState;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const H: &str = "1795600000000-0000-dev1";

#[derive(Clone, Default)]
struct Garmin {
    activities: Arc<Mutex<Vec<Value>>>,
    /// What the download of an activity answers, instead of its trace.
    files: Arc<Mutex<HashMap<u64, StatusCode>>>,
    expired: Arc<Mutex<bool>>,
    /// How long a download takes.
    slow: Arc<Mutex<Duration>>,
    calls: Arc<Mutex<Vec<String>>>,
}

fn gpx() -> &'static str {
    r#"<gpx><trk><trkseg><trkpt lat="48" lon="2"><time>2026-12-01T07:00:00Z</time></trkpt><trkpt lat="48.01" lon="2"><time>2026-12-01T07:10:00Z</time></trkpt></trkseg></trk></gpx>"#
}

fn zipped(name: &str, data: &[u8]) -> Vec<u8> {
    let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    z.start_file(name, zip::write::SimpleFileOptions::default())
        .unwrap();
    z.write_all(data).unwrap();
    z.finish().unwrap().into_inner()
}

async fn handle(
    State(g): State<Garmin>,
    Query(q): Query<HashMap<String, String>>,
    req: Request,
) -> Response {
    let path = req.uri().path().trim_start_matches('/').to_string();
    let auth = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    g.calls
        .lock()
        .unwrap()
        .push(format!("{path}?{}", req.uri().query().unwrap_or("")));
    if path.ends_with("personal-api-key/token") {
        let expired = *g.expired.lock().unwrap();
        return match auth.as_str() {
            _ if req.method() != "POST" => StatusCode::METHOD_NOT_ALLOWED.into_response(),
            "ApiKey KEY" if !expired => "TOKEN\n".into_response(),
            "ApiKey NEW" => "TOKEN\n".into_response(),
            "ApiKey BOB" => "BOBS\n".into_response(),
            _ => StatusCode::UNAUTHORIZED.into_response(),
        };
    }
    let name = match auth.as_str() {
        "Bearer TOKEN" => "alex",
        "Bearer BOBS" => "bob",
        _ => return StatusCode::UNAUTHORIZED.into_response(),
    };
    if let Some(id) = path.strip_prefix("download-service/files/activity/") {
        let wait = *g.slow.lock().unwrap();
        tokio::time::sleep(wait).await;
        let id: u64 = id.parse().unwrap();
        return match g.files.lock().unwrap().get(&id) {
            Some(s) => s.into_response(),
            // Each file differs, as real ones do.
            None => zipped(
                &format!("{id}_ACTIVITY.gpx"),
                format!("{}<!--{id}-->", gpx()).as_bytes(),
            )
            .into_response(),
        };
    }
    match path.as_str() {
        "userprofile-service/userprofile/settings" => {
            Json(json!({ "displayName": name })).into_response()
        }
        "activity-service/activity/activityTypes/simple" => Json(json!([
            { "key": "running", "parent": null },
            { "key": "trail_running", "parent": "running" },
            { "key": "lap_swimming", "parent": "swimming" },
            { "key": "tennis", "parent": "racket_sports" },
        ]))
        .into_response(),
        "activitylist-service/activities/search/activities" => {
            let n = |k: &str| q[k].parse::<usize>().unwrap();
            let since = q.get("startDate").cloned().unwrap_or_default();
            let all = g.activities.lock().unwrap();
            // Fewer per page than asked for: only an empty page is the end.
            let page: Vec<Value> = all
                .iter()
                .filter(|a| a["startTimeLocal"].as_str().unwrap() >= since.as_str())
                .skip(n("start"))
                .take(n("limit").min(2))
                .cloned()
                .collect();
            Json(page).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// An activity `days` ago, at 07:00 UTC, on UTC+3.
fn activity(id: u64, kind: &str, days: i64) -> Value {
    let day = (chrono::Utc::now() - chrono::TimeDelta::days(days)).date_naive();
    json!({
        "activityId": id, "activityName": format!("Outing {id}"),
        "activityType": { "typeKey": kind },
        "startTimeGMT": format!("{day} 07:00:00"), "startTimeLocal": format!("{day} 10:00:00"),
        "distance": 10_000.0, "duration": 3_000.0, "elapsedDuration": 3_600.0,
        "elevationGain": 120.0, "hasPolyline": true,
    })
}

async fn setup() -> (Garmin, AppState, Client) {
    setup_with(|_| {}).await
}

async fn setup_with(edit: impl FnOnce(&mut FileConfig)) -> (Garmin, AppState, Client) {
    setup_on(|app| app, edit).await
}

async fn setup_on(
    wrap: impl FnOnce(Router) -> Router,
    edit: impl FnOnce(&mut FileConfig),
) -> (Garmin, AppState, Client) {
    let garmin = Garmin::default();
    *garmin.activities.lock().unwrap() = vec![
        activity(5, "trail_running", 1),
        activity(4, "lap_swimming", 2),
        activity(3, "tennis", 3),
        activity(2, "running", 40),
        activity(1, "running", 400),
    ];
    let app = Router::new()
        .fallback(any(handle))
        .with_state(garmin.clone());
    let server = Server::start(wrap(app)).await;
    let api = server.url("garmin.example.org", "");
    let state = state_with_http(
        |f| {
            edit(f);
            f.connectors
                .insert("garmin".into(), [("api".into(), api)].into());
        },
        server.http.clone(),
    )
    .await;
    let c = login(&state).await;
    let mut fields = vec![
        field("km", "run", "Distance", "km"),
        field("min", "run", "Duration", "min"),
        field("up", "run", "Climb", "m"),
        field("len", "swim", "Length", "m"),
    ];
    for (i, f) in fields.iter_mut().enumerate() {
        f["sort_order"] = json!(i);
    }
    let mut swim = tile("swim", "Swims", H);
    swim["span"] = json!(1);
    let push = json!({ "changes": {
        "tile": [tile("run", "Runs", H), swim, tile("rest", "Others", H)],
        "tile_field": fields,
    } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    std::mem::forget(server);
    (garmin, state, c)
}

async fn add(c: &Client, key: &str) -> (StatusCode, Value) {
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/garmin/accounts",
            Some(json!({ "key": key })),
            None,
        )
        .await;
    (s, v)
}

/// The account once a new reading is over.
async fn settled(c: &Client, since: &Value) -> Value {
    for _ in 0..1500 {
        let (_, v, _) = c
            .req("GET", "/api/v1/connectors/garmin/accounts", None, None)
            .await;
        let a = &v["accounts"][0];
        if a["syncing"] == false
            && !a["last_sync_at"].is_null()
            && a["last_sync_at"] != since["last_sync_at"]
        {
            return a.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

async fn account(c: &Client) -> Value {
    let (s, v) = add(c, "KEY").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    settled(c, &Value::Null).await
}

async fn link(c: &Client, acc: &Value, tile: &str, settings: Value) -> Value {
    let (s, v, _) = c
        .req(
            "POST",
            "/api/v1/connectors/garmin/links",
            Some(json!({ "account_id": acc["id"], "tile_id": tile, "settings": settings })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["link"].clone()
}

async fn sync(c: &Client, acc: &Value) -> Value {
    let path = format!(
        "/api/v1/connectors/garmin/accounts/{}/sync",
        acc["id"].as_str().unwrap()
    );
    let (s, _, _) = c.req("POST", &path, None, None).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    settled(c, acc).await
}

async fn rows(c: &Client, table: &str) -> Vec<Value> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    v["changes"][table].as_array().cloned().unwrap_or_default()
}

/// The live events of a tile, oldest first.
async fn events(c: &Client, tile: &str) -> Vec<Value> {
    let mut out = rows(c, "event").await;
    out.retain(|e| e["tile_id"] == tile && e["deleted_at"].is_null());
    out.sort_by_key(|e| e["occurred_at"].as_str().unwrap().to_string());
    out
}

fn downloads(g: &Garmin) -> usize {
    let calls = g.calls.lock().unwrap();
    calls.iter().filter(|c| c.contains("download")).count()
}

#[tokio::test]
async fn the_key_is_checked_and_stays_sealed() {
    let (garmin, _state, c) = setup().await;
    for key in ["WRONG", "K\u{e9}Y"] {
        let (s, v) = add(&c, key).await;
        assert_eq!(
            (s, &v["code"]),
            (StatusCode::BAD_REQUEST, &json!("garmin.bad_key")),
            "{v}"
        );
    }
    let acc = account(&c).await;
    assert_eq!(
        (&acc["name"], &acc["stored"]),
        (&json!("alex"), &json!(["key"]))
    );
    assert!(!acc.to_string().contains("KEY"));

    // A key that expired is said by the next reading.
    *garmin.expired.lock().unwrap() = true;
    let acc = sync(&c, &acc).await;
    assert!(
        acc["last_error"].to_string().contains("garmin.bad_key"),
        "{acc}"
    );
}

#[tokio::test]
async fn an_expired_key_is_replaced_and_the_links_go_on() {
    let (garmin, _state, c) = setup().await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "run", json!({})).await;
    settled(&c, &acc).await;
    *garmin.expired.lock().unwrap() = true;
    let acc = sync(&c, &acc).await;
    assert!(!acc["last_error"].is_null());
    let path = format!(
        "/api/v1/connectors/garmin/accounts/{}",
        acc["id"].as_str().unwrap()
    );
    let replace = |body: Value| c.req("PATCH", &path, Some(body), None);
    // A refused key, someone else's, or nothing: the account keeps what it had.
    let (s, v, _) = replace(json!({ "key": "WRONG" })).await;
    assert_eq!(
        (s, &v["code"]),
        (StatusCode::BAD_REQUEST, &json!("garmin.bad_key"))
    );
    let (s, v, _) = replace(json!({ "key": "BOB" })).await;
    assert_eq!(
        (s, &v["code"], &v["args"]["name"]),
        (
            StatusCode::BAD_REQUEST,
            &json!("accounts.other_account"),
            &json!("bob")
        )
    );
    for nothing in [json!({}), json!({ "key": " " }), json!({ "key": 3 })] {
        let (s, _, _) = replace(nothing).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }
    let day = activity(7, "running", 0);
    garmin.activities.lock().unwrap().insert(0, day);
    let (s, v, _) = replace(json!({ "key": " NEW " })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["links"][0]["id"], l["id"]);
    assert!(!v.to_string().contains("NEW"));
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(events(&c, "run").await.len(), 4, "the same tile goes on");
}

#[tokio::test]
async fn the_history_becomes_events_with_their_traces_once() {
    let (garmin, _state, c) = setup().await;
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null);
    // The whole history, over several pages, and the trail run is a run.
    let runs = events(&c, "run").await;
    let notes: Vec<_> = runs.iter().map(|e| e["note"].as_str().unwrap()).collect();
    assert_eq!(notes, ["Outing 1", "Outing 2", "Outing 5"]);
    let last = &runs[2];
    let m: Value = serde_json::from_str(last["measures"].as_str().unwrap()).unwrap();
    assert_eq!(m, json!({ "km": 10.0, "min": 50.0, "up": 120.0 }));
    assert_eq!(
        (&last["tz_offset"], &last["ended_at"]),
        (&json!(180), &Value::Null)
    );
    let source: Value = serde_json::from_str(last["source"].as_str().unwrap()).unwrap();
    assert_eq!(source, json!({ "garmin": "trail_running", "uid": "5" }));
    let files = rows(&c, "attachment").await;
    assert_eq!(files.len(), 3);
    assert!(files.iter().all(|f| f["kind"] == "trace"));

    // Reading again: only the last days are asked for, nothing new, no file fetched twice.
    let asked = downloads(&garmin);
    let acc = sync(&c, &acc).await;
    assert_eq!(
        (events(&c, "run").await.len(), downloads(&garmin)),
        (3, asked)
    );
    let calls = garmin.calls.lock().unwrap().clone();
    assert!(calls.iter().any(|c| c.contains("startDate=")), "{calls:?}");

    // A new activity arrives with its trace.
    garmin
        .activities
        .lock()
        .unwrap()
        .insert(0, activity(6, "running", 0));
    sync(&c, &acc).await;
    assert_eq!(events(&c, "run").await.len(), 4);
    assert_eq!(rows(&c, "attachment").await.len(), 4);
}

#[tokio::test]
async fn each_kind_goes_to_its_tile_and_traces_can_be_left_out() {
    let (garmin, _state, c) = setup().await;
    let acc = account(&c).await;
    let l = link(
        &c,
        &acc,
        "swim",
        json!({ "what": "swimming", "traces": false }),
    )
    .await;
    let acc = settled(&c, &acc).await;
    link(
        &c,
        &acc,
        "rest",
        json!({ "what": "other", "traces": false }),
    )
    .await;
    let acc = settled(&c, &acc).await;
    let (swims, rest) = (events(&c, "swim").await, events(&c, "rest").await);
    assert_eq!((swims.len(), rest.len()), (1, 1));
    assert_eq!(rest[0]["note"], "Outing 3");
    // Metres are the length of a swim; the tile keeps periods, so the event has an end.
    assert_eq!(swims[0]["measures"], json!({ "len": 10_000.0 }).to_string());
    assert!(swims[0]["ended_at"].as_str().unwrap().contains("T08:00:00"));
    assert_eq!(downloads(&garmin), 0);

    // Wanted at last: the events already there get their trace.
    let path = format!(
        "/api/v1/connectors/garmin/links/{}/settings",
        l["id"].as_str().unwrap()
    );
    let body = json!({ "what": "swimming", "traces": true });
    c.req("PATCH", &path, Some(body), None).await;
    settled(&c, &acc).await;
    assert_eq!(events(&c, "swim").await.len(), 1);
    assert_eq!(rows(&c, "attachment").await.len(), 1);
}

#[tokio::test]
async fn a_file_that_fails_waits_and_one_that_does_not_exist_is_left_out() {
    let (garmin, _state, c) = setup().await;
    garmin
        .files
        .lock()
        .unwrap()
        .extend([(5, StatusCode::BAD_GATEWAY), (2, StatusCode::NOT_FOUND)]);
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    // One broken file is not Garmin being down: the others are there, the account is fine.
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(
        (&acc["stats"]["traces"], &acc["stats"]["waiting"]),
        (&json!(1), &json!(1))
    );
    let path = format!(
        "/api/v1/connectors/garmin/accounts/{}/diagnostics",
        acc["id"].as_str().unwrap()
    );
    let (_, d, _) = c.req("GET", &path, None, None).await;
    assert!(d.to_string().contains("in_error"), "{d}");

    // It works later; the missing one is not asked for again.
    garmin.files.lock().unwrap().remove(&5);
    let asked = downloads(&garmin);
    let acc = sync(&c, &acc).await;
    assert_eq!(
        (&acc["stats"]["waiting"], downloads(&garmin)),
        (&json!(0), asked + 1)
    );

    // Garmin asks to slow down: said, and the file still waits.
    garmin
        .files
        .lock()
        .unwrap()
        .insert(7, StatusCode::TOO_MANY_REQUESTS);
    garmin
        .activities
        .lock()
        .unwrap()
        .insert(0, activity(7, "running", 0));
    let acc = sync(&c, &acc).await;
    assert!(
        acc["last_error"]
            .to_string()
            .contains("garmin.rate_limited"),
        "{acc}"
    );
    assert_eq!(events(&c, "run").await.len(), 4);
    garmin.files.lock().unwrap().clear();
    let acc = sync(&c, &acc).await;
    assert_eq!(
        (&acc["last_error"], &acc["stats"]["traces"]),
        (&Value::Null, &json!(1))
    );
}

#[tokio::test]
async fn three_files_failing_in_a_row_are_garmin_being_down() {
    let (garmin, _state, c) = setup().await;
    let down = StatusCode::INTERNAL_SERVER_ERROR;
    garmin
        .files
        .lock()
        .unwrap()
        .extend([(5, down), (2, down), (1, down)]);
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    assert!(
        acc["last_error"].to_string().contains("garmin.http"),
        "{acc}"
    );
    assert_eq!(events(&c, "run").await.len(), 3, "the events are kept");
}

#[tokio::test]
async fn ticking_another_kind_does_not_wait_for_the_traces() {
    let (garmin, _state, c) = setup().await;
    *garmin.slow.lock().unwrap() = Duration::from_millis(700);
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    // The events are there while the files are still being fetched.
    while events(&c, "run").await.is_empty() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    link(&c, &acc, "swim", json!({ "what": "swimming" })).await;
    for _ in 0..500 {
        if rows(&c, "attachment").await.len() == 4 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(events(&c, "swim").await.len(), 1);
    assert_eq!(
        rows(&c, "attachment").await.len(),
        4,
        "and no trace is lost"
    );
}

#[tokio::test]
async fn an_outing_from_strava_is_the_same_fact_and_keeps_its_trace() {
    let (garmin, _state, c) = setup().await;
    let day = (chrono::Utc::now() - chrono::TimeDelta::days(1)).date_naive();
    let mut strava = event("s1", "run", H);
    strava["occurred_at"] = json!(format!("{day}T07:02:00.000Z"));
    strava["source"] =
        json!(json!({ "trace": "fit", "uid": "strava:9", "from": "strava" }).to_string());
    let mut erased = event(&event_id("run", "1"), "run", H);
    erased["deleted_at"] = json!("2026-12-01T00:00:00.000Z");
    let file = json!({
        "id": "f1", "event_id": "s1", "kind": "trace", "name": "9.fit", "mime": "application/vnd.ant.fit",
        "size": 3, "sha256": "ab".repeat(32), "thumb": null, "created_at": "2026-12-01T00:00:00.000Z",
        "updated_at": H, "device_id": "dev1",
    });
    // Apple Health had it too, already linked to Strava's.
    let mut health = event("h1", "run", H);
    health["occurred_at"] = json!(format!("{day}T07:01:00.000Z"));
    health["source"] = json!(json!({ "health": "running", "uid": "w1" }).to_string());
    health["same_as"] = json!("s1");
    let push = json!({ "changes": { "event": [strava, health, erased], "attachment": [file] } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");

    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    settled(&c, &acc).await;
    let all = events(&c, "run").await;
    let garmin_id = event_id("run", "5");
    let strava = all.iter().find(|e| e["id"] == "s1").unwrap();
    assert_eq!(strava["same_as"], json!(garmin_id));
    let health = all.iter().find(|e| e["id"] == "h1").unwrap();
    assert_eq!(health["same_as"], json!(garmin_id), "links stay flat");
    let files = rows(&c, "attachment").await;
    let of = |id: &str| files.iter().filter(|f| f["event_id"] == id).count();
    assert_eq!(of(&garmin_id), 1, "Strava's file, not a second one");
    assert_eq!(downloads(&garmin), 1, "only the run of 40 days ago");
    // What was in the trash did not come back.
    assert!(all.iter().all(|e| e["note"] != "Outing 1"));
}

/// What the links of the account still wait for.
async fn waiting(state: &AppState, acc: &Value) -> Value {
    let links = state
        .db
        .connector_links_of(acc["id"].as_str().unwrap())
        .await
        .unwrap();
    links[0].state["traces"].clone()
}

#[tokio::test]
async fn a_refused_file_is_tried_five_times_even_behind_an_erased_event() {
    let (garmin, state, c) = setup().await;
    garmin
        .files
        .lock()
        .unwrap()
        .insert(5, StatusCode::FORBIDDEN);
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let mut acc = settled(&c, &acc).await;
    assert_eq!(waiting(&state, &acc).await, json!([[5, 1]]));
    for tries in 2..5 {
        acc = sync(&c, &acc).await;
        assert_eq!(waiting(&state, &acc).await, json!([[5, tries]]));
    }
    // An event trashed while its file waits is forgotten, and the count goes on.
    let l = state
        .db
        .connector_links_of(acc["id"].as_str().unwrap())
        .await
        .unwrap();
    let mut s = l[0].state.clone();
    s["traces"] = json!([[5, 4], [99, 0]]);
    state.db.save_connector_link_state(&l[0], &s).await.unwrap();
    acc = sync(&c, &acc).await;
    assert_eq!(waiting(&state, &acc).await, json!([]));
    assert_eq!(acc["last_error"], Value::Null);
}

#[tokio::test]
async fn a_trace_erased_for_good_is_not_kept_again() {
    let (_garmin, state, c) = setup().await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "swim", json!({ "what": "swimming" })).await;
    let acc = settled(&c, &acc).await;
    let file = rows(&c, "attachment").await.remove(0);
    let gone = json!({ "id": file["id"], "tbl": "attachment", "updated_at": "9999999999999-0000-dev1", "device_id": "dev1" });
    let push = json!({ "changes": { "purge": [gone] } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    assert_eq!(state.db.blobs_used(uid).await.unwrap(), 0);
    // Everything is read again: the file is fetched, but not kept.
    let path = format!(
        "/api/v1/connectors/garmin/links/{}/reimport",
        l["id"].as_str().unwrap()
    );
    let (s, _, _) = c.req("POST", &path, None, None).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let acc = settled(&c, &acc).await;
    assert_eq!(
        (&acc["stats"]["traces"], &acc["stats"]["waiting"]),
        (&json!(0), &json!(0))
    );
    assert_eq!(state.db.blobs_used(uid).await.unwrap(), 0);
}

#[tokio::test]
async fn a_long_reading_does_not_undo_a_change_of_settings() {
    let (_garmin, state, c) = setup().await;
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({ "traces": false })).await;
    settled(&c, &acc).await;
    let old = state
        .db
        .connector_links_of(acc["id"].as_str().unwrap())
        .await
        .unwrap()
        .remove(0);
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    let mut other = old.settings.clone();
    other.insert("what".into(), json!("cycling"));
    state
        .db
        .set_connector_link_settings(uid, &old.id, &other, true)
        .await
        .unwrap();
    let kept = state
        .db
        .save_connector_link_state(&old, &json!({ "done": true }))
        .await
        .unwrap();
    assert!(!kept);
    let now = state
        .db
        .connector_link(uid, &old.id)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(now.state["done"], json!(true));
}

#[tokio::test]
async fn files_wait_when_there_is_no_room_left() {
    let (garmin, state, c) =
        setup_with(|f| f.attachments.max_per_user = Some(Size::Bytes(1))).await;
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null);
    assert_eq!(
        (
            waiting(&state, &acc).await.as_array().unwrap().len(),
            downloads(&garmin)
        ),
        (3, 1)
    );
}

/// Merges the tile `from` into `to` as the app does: the events move with their ids, then the links.
async fn merge_tiles(c: &Client, from: &str, to: &str) {
    let mut moved = events(c, from).await;
    for e in &mut moved {
        e["tile_id"] = json!(to);
        e["updated_at"] = json!("9000000000000-0000-dev1");
    }
    let mut old = tile(from, "Merged", "9000000000000-0001-dev1");
    old["deleted_at"] = json!("2026-12-23T09:00:00Z");
    let push = json!({ "changes": { "event": moved, "tile": [old] } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let body = json!({ "target": to, "sources": [from] });
    let (s, v, _) = c
        .req("POST", "/api/v1/tiles/merge-links", Some(body), None)
        .await;
    assert_eq!((s, &v["moved"]), (StatusCode::OK, &json!(1)), "{v}");
}

#[tokio::test]
async fn activities_that_followed_a_merged_tile_are_not_read_twice() {
    let (garmin, _state, c) = setup().await;
    garmin
        .files
        .lock()
        .unwrap()
        .insert(5, StatusCode::INTERNAL_SERVER_ERROR);
    let acc = account(&c).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    // The last run still waits for its trace when its tile is merged into another one.
    assert_eq!(rows(&c, "attachment").await.len(), 2);
    merge_tiles(&c, "run", "rest").await;

    garmin.files.lock().unwrap().clear();
    garmin
        .activities
        .lock()
        .unwrap()
        .insert(0, activity(6, "running", 0));
    let acc = sync(&c, &acc).await;
    let runs = events(&c, "rest").await;
    let notes: Vec<_> = runs.iter().map(|e| e["note"].as_str().unwrap()).collect();
    assert_eq!(notes, ["Outing 1", "Outing 2", "Outing 5", "Outing 6"]);
    // Its trace follows it, under the id it kept.
    let files = rows(&c, "attachment").await;
    assert_eq!(files.len(), 4);
    assert!(files
        .iter()
        .any(|f| f["event_id"] == event_id("run", "5").as_str()));

    // One that is put in the trash after the merge stays there.
    let mut gone = runs[2].clone();
    gone["deleted_at"] = json!("2026-12-23T10:00:00Z");
    gone["updated_at"] = json!("9000000000001-0000-dev1");
    let push = json!({ "changes": { "event": [gone] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    sync(&c, &acc).await;
    assert_eq!(events(&c, "rest").await.len(), 3);
}

/// Garmin for the rules every connector follows (`common/contract.rs`).
struct Contract(Garmin, More, contract::Account);

impl Subject for Contract {
    const ID: &'static str = "garmin";
    const UNIT: &'static str = "km";

    async fn start() -> (Self, Client) {
        let more = More::default();
        let (garmin, _state, c) = setup_on(|app| more.over(app, |_| None), |_| {}).await;
        // All recent: each reading lists the last days again.
        *garmin.activities.lock().unwrap() =
            (1..4).map(|i| activity(i, "running", i as i64)).collect();
        let account = contract::Account::add(&c, Self::ID, json!({ "key": "KEY" })).await;
        (Contract(garmin, more, account), c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        self.2.link(c, tile, json!({})).await;
    }
    async fn read_again(&self, c: &Client, _tile: &str) {
        self.2.sync(c).await;
    }
    fn one_more(&self) {
        let mut all = self.0.activities.lock().unwrap();
        all.insert(0, activity(9, "running", 0));
    }
}

impl Live for Contract {
    fn parts(&self) -> (&More, &contract::Account) {
        (&self.1, &self.2)
    }
    fn settings() -> (Value, Value) {
        (json!({ "what": "swimming" }), json!({}))
    }
}

contract!(Contract, live);
