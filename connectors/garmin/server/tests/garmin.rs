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
    /// The nights, the summaries of the days and the weighings, as the API gives them.
    nights: Arc<Mutex<Vec<Value>>>,
    days: Arc<Mutex<Vec<Value>>>,
    weighings: Arc<Mutex<Vec<Value>>>,
    /// The endpoint that answers an error, and which one.
    broken: Arc<Mutex<Option<(String, StatusCode)>>>,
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
    if let Some((what, status)) = &*g.broken.lock().unwrap() {
        if path.contains(what) {
            return status.into_response();
        }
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
        _ => health(&g, &path, &q),
    }
}

/// What was measured between two days. Too many days at once are refused, as Garmin does.
fn health(g: &Garmin, path: &str, q: &HashMap<String, String>) -> Response {
    let of = |all: &Mutex<Vec<Value>>, from: &str, to: &str, most: i64| -> Option<Vec<Value>> {
        let day = |s: &str| s.parse::<chrono::NaiveDate>().unwrap();
        if (day(to) - day(from)).num_days() >= most {
            return None;
        }
        let mut found = all.lock().unwrap().clone();
        found.retain(|v| (from..=to).contains(&v["calendarDate"].as_str().unwrap()));
        Some(found)
    };
    let between = || (q["startDate"].as_str(), q["endDate"].as_str());
    let answer = match path {
        "sleep-service/sleep/dailySleepSummariesByDate" => {
            let (from, to) = between();
            of(&g.nights, from, to, 31).map(|a| json!(a))
        }
        "usersummary-service/v2/dailysummaries" => {
            let (from, to) = between();
            of(&g.days, from, to, 366).map(|a| json!({ "data": a }))
        }
        _ => {
            let Some(range) = path.strip_prefix("weight-service/weight/range/") else {
                return StatusCode::NOT_FOUND.into_response();
            };
            assert_eq!(q["includeAll"], "true");
            let (from, to) = range.split_once('/').unwrap();
            of(&g.weighings, from, to, 366).map(|a| {
                let days: Vec<Value> = a
                    .iter()
                    .map(|w| json!({ "allWeightMetrics": [w] }))
                    .collect();
                json!({ "dailyWeightSummaries": days })
            })
        }
    };
    answer.map_or(StatusCode::BAD_REQUEST.into_response(), |a| {
        Json(a).into_response()
    })
}

fn day(ago: i64) -> chrono::NaiveDate {
    (chrono::Utc::now() - chrono::TimeDelta::days(ago)).date_naive()
}

/// The night that ended `ago` days ago: from 22:00 to 06:00 UTC, on UTC+3, `asleep` minutes of it.
fn night(ago: i64, asleep: i64) -> Value {
    json!({
        "calendarDate": day(ago),
        "sleepStartTimestampGMT": format!("{}T22:00:00.0", day(ago + 1)),
        "sleepEndTimestampGMT": format!("{}T06:00:00.0", day(ago)),
        "sleepStartTimestampLocal": format!("{}T01:00:00.0", day(ago)),
        "sleepTimeSeconds": asleep * 60,
    })
}

fn summary(ago: i64, steps: Value, heart: Value) -> Value {
    json!({
        "calendarDate": day(ago),
        "movement": { "steps": { "value": steps } },
        "heartRate": { "restingValue": heart },
    })
}

fn weighing(ago: i64, hour: u32, weight: f64) -> Value {
    let at = day(ago)
        .and_hms_opt(hour, 0, 0)
        .unwrap()
        .and_utc()
        .timestamp_millis();
    json!({ "calendarDate": day(ago), "timestampGMT": at, "date": at + 3_600_000, "weight": weight })
}

/// Makes a tile, with one field when it has a unit.
async fn health_tile(c: &Client, id: &str, span: bool, unit: Option<&str>) {
    let mut t = tile(id, id, H);
    t["span"] = json!(i32::from(span));
    let fields: Vec<Value> = unit
        .map(|u| field(&format!("{id}-value"), id, "Value", u))
        .into_iter()
        .collect();
    let push = json!({ "changes": { "tile": [t], "tile_field": fields } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

/// The value of an event of a tile made by `health_tile`.
fn value(e: &Value) -> f64 {
    let measures: Value = serde_json::from_str(e["measures"].as_str().unwrap_or("{}")).unwrap();
    measures[format!("{}-value", e["tile_id"].as_str().unwrap())]
        .as_f64()
        .unwrap()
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
    let (garmin, state, c) = setup().await;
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
    // The history read again only completes the events: no file is fetched.
    let fetched = downloads(&garmin);
    let acc = read_history_again(&c, &acc, &l).await;
    assert_eq!(downloads(&garmin), fetched);
    // Other settings read everything as new: the file is fetched, but not kept.
    let path = format!(
        "/api/v1/connectors/garmin/links/{}/settings",
        l["id"].as_str().unwrap()
    );
    for traces in [false, true] {
        let body = json!({ "what": "swimming", "traces": traces });
        let (s, v, _) = c.req("PATCH", &path, Some(body), None).await;
        assert!(s.is_success(), "{v}");
        settled(&c, &acc).await;
    }
    let acc = settled(&c, &acc).await;
    assert_ne!(downloads(&garmin), fetched);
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
#[tokio::test]
async fn nights_are_periods_and_follow_what_garmin_corrects() {
    let (garmin, _state, c) = setup().await;
    // Of the last days, further than one request reaches, and before the first empty stretches.
    *garmin.nights.lock().unwrap() = [0, 1, 2, 45, 400].map(|ago| night(ago, 420)).to_vec();
    // Watch taken off: a date with nothing in it.
    garmin.nights.lock().unwrap().push(json!({
        "calendarDate": day(3), "sleepStartTimestampGMT": null, "sleepTimeSeconds": null,
    }));
    health_tile(&c, "sleep", true, Some("min")).await;
    let acc = account(&c).await;
    link(&c, &acc, "sleep", json!({ "what": "sleep" })).await;
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let first = events(&c, "sleep").await;
    assert_eq!(first.len(), 5, "{first:#?}");
    let last = &first[4];
    assert_eq!(last["occurred_at"], format!("{}T22:00:00.000Z", day(1)));
    assert_eq!(last["ended_at"], format!("{}T06:00:00.000Z", day(0)));
    assert_eq!((&last["tz_offset"], value(last)), (&json!(180), 420.0));
    // Only what the account feeds is asked for.
    let asked = |what: &str| {
        let calls = garmin.calls.lock().unwrap();
        calls.iter().filter(|c| c.contains(what)).count()
    };
    assert_eq!((asked("activit"), asked("dailysummaries")), (0, 0));

    // One gets a note, one goes to the trash, one is erased for good.
    let mut noted = last.clone();
    noted["note"] = json!("Bad dreams");
    noted["updated_at"] = json!(format!(
        "{}0-0000-dev1",
        chrono::Utc::now().timestamp_millis()
    ));
    let mut binned = first[3].clone();
    binned["deleted_at"] = json!("2026-12-02T00:00:00.000Z");
    binned["updated_at"] = noted["updated_at"].clone();
    let push = json!({ "changes": { "event": [noted, binned] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    // The watch synced late: every night of the last days is longer than first said.
    *garmin.nights.lock().unwrap() = [0, 1, 2, 45, 400].map(|ago| night(ago, 450)).to_vec();
    let calls = asked("dailySleep");
    let acc = sync(&c, &acc).await;
    assert_eq!(asked("dailySleep"), calls + 1, "the past is not read again");
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let after = events(&c, "sleep").await;
    // The old ones stay as they were read, the one in the trash stays there.
    let minutes: Vec<f64> = after.iter().map(value).collect();
    assert_eq!(minutes, [420.0, 420.0, 450.0, 450.0]);
    assert_eq!(after[3]["note"], "Bad dreams");
    // Nothing new: nothing is written.
    sync(&c, &acc).await;
    assert_eq!(events(&c, "sleep").await, after);
}

#[tokio::test]
async fn steps_and_heart_rate_are_those_of_finished_days() {
    let (garmin, _state, c) = setup().await;
    *garmin.days.lock().unwrap() = vec![
        summary(500, json!(4000), Value::Null),
        // The watch stayed on the table.
        summary(2, json!(0), Value::Null),
        summary(1, json!(12_345), json!(52)),
        summary(0, json!(800), json!(60)),
    ];
    health_tile(&c, "steps", false, Some("")).await;
    health_tile(&c, "heart", false, Some("bpm")).await;
    let acc = account(&c).await;
    link(&c, &acc, "steps", json!({ "what": "steps" })).await;
    let acc = settled(&c, &acc).await;
    link(&c, &acc, "heart", json!({ "what": "resting_heart_rate" })).await;
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let steps = events(&c, "steps").await;
    assert_eq!(
        steps.iter().map(value).collect::<Vec<_>>(),
        [4000.0, 12_345.0]
    );
    assert_eq!(steps[1]["occurred_at"], format!("{}T12:00:00.000Z", day(1)));
    assert_eq!(steps[1]["ended_at"], Value::Null);
    let heart = events(&c, "heart").await;
    assert_eq!(heart.iter().map(value).collect::<Vec<_>>(), [52.0]);
}

#[tokio::test]
async fn each_weighing_is_an_event() {
    let (garmin, _state, c) = setup().await;
    // Two on one day; in grams, as Garmin Connect counts them.
    *garmin.weighings.lock().unwrap() = vec![
        weighing(1, 7, 71.234),
        weighing(1, 20, 72.0),
        weighing(200, 7, 70_500.0),
    ];
    health_tile(&c, "weight", false, Some("kg")).await;
    let acc = account(&c).await;
    link(&c, &acc, "weight", json!({ "what": "weight" })).await;
    let acc = settled(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let all = events(&c, "weight").await;
    let kilos: Vec<f64> = all.iter().map(value).collect();
    assert_eq!(kilos, [70.5, 71.23, 72.0]);
    assert_eq!(all[1]["tz_offset"], 60);
}

#[tokio::test]
async fn a_health_stream_that_fails_holds_nothing_else_back() {
    let (garmin, _state, c) = setup().await;
    *garmin.days.lock().unwrap() = vec![summary(1, json!(9000), Value::Null)];
    *garmin.nights.lock().unwrap() = vec![night(1, 400)];
    *garmin.broken.lock().unwrap() = Some(("dailySleep".into(), StatusCode::INTERNAL_SERVER_ERROR));
    health_tile(&c, "sleep", true, None).await;
    health_tile(&c, "steps", false, Some("")).await;
    let acc = account(&c).await;
    link(&c, &acc, "sleep", json!({ "what": "sleep" })).await;
    let acc = settled(&c, &acc).await;
    link(&c, &acc, "steps", json!({ "what": "steps" })).await;
    let acc = settled(&c, &acc).await;
    link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    assert!(
        acc["last_error"].to_string().contains("garmin.http"),
        "{acc}"
    );
    assert_eq!(events(&c, "steps").await.len(), 1);
    assert_eq!(events(&c, "run").await.len(), 3);
    assert_eq!(downloads(&garmin), 3);
    // Once Garmin is well again, the history comes.
    *garmin.broken.lock().unwrap() = None;
    let acc = sync(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    assert_eq!(events(&c, "sleep").await.len(), 1);

    // The other way round: the days are read when the activities cannot be.
    *garmin.broken.lock().unwrap() = Some(("activitylist".into(), StatusCode::BAD_GATEWAY));
    garmin
        .days
        .lock()
        .unwrap()
        .push(summary(2, json!(7000), Value::Null));
    let acc = sync(&c, &acc).await;
    assert!(acc["last_error"].to_string().contains("502"), "{acc}");
    assert_eq!(events(&c, "steps").await.len(), 2);
}

#[tokio::test]
async fn a_history_cut_short_goes_on_where_it_stopped() {
    let (garmin, _state, c) = setup().await;
    *garmin.weighings.lock().unwrap() = vec![weighing(1, 7, 71.0), weighing(40, 7, 72.0)];
    // The second stretch of days fails.
    let second = format!("/{}", day(31));
    let fail = |status| *garmin.broken.lock().unwrap() = Some((second.clone(), status));
    fail(StatusCode::BAD_GATEWAY);
    health_tile(&c, "weight", false, Some("kg")).await;
    let acc = account(&c).await;
    link(&c, &acc, "weight", json!({ "what": "weight" })).await;
    let acc = settled(&c, &acc).await;
    assert!(acc["last_error"].to_string().contains("502"), "{acc}");
    assert_eq!(events(&c, "weight").await.len(), 1);
    // Older days are refused for good: they are taken for empty, and the rest is still read.
    garmin.weighings.lock().unwrap().push(weighing(70, 7, 73.0));
    fail(StatusCode::BAD_REQUEST);
    let acc = sync(&c, &acc).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let all = events(&c, "weight").await;
    assert_eq!(all.iter().map(value).collect::<Vec<_>>(), [73.0, 71.0]);
}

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

/// The same rules for what is read by range of days.
mod health_streams {
    use super::*;

    struct Steps(Garmin, More, contract::Account);

    impl Subject for Steps {
        const ID: &'static str = "garmin";

        async fn start() -> (Self, Client) {
            let more = More::default();
            let (garmin, _state, c) = setup_on(|app| more.over(app, |_| None), |_| {}).await;
            *garmin.days.lock().unwrap() = (1..4)
                .map(|i| summary(i, json!(1000 * i), json!(50)))
                .collect();
            let account = contract::Account::add(&c, Self::ID, json!({ "key": "KEY" })).await;
            (Steps(garmin, more, account), c)
        }
        async fn read(&self, c: &Client, tile: &str) {
            self.2.link(c, tile, json!({ "what": "steps" })).await;
        }
        async fn read_again(&self, c: &Client, _tile: &str) {
            self.2.sync(c).await;
        }
        fn one_more(&self) {
            let mut all = self.0.days.lock().unwrap();
            all.push(summary(5, json!(5000), json!(50)));
        }
    }

    impl Live for Steps {
        fn parts(&self) -> (&More, &contract::Account) {
            (&self.1, &self.2)
        }
        fn settings() -> (Value, Value) {
            (
                json!({ "what": "resting_heart_rate" }),
                json!({ "what": "steps" }),
            )
        }
    }

    contract!(Steps, live);
}

#[tokio::test]
async fn values_reach_fields_in_the_units_of_the_picker() {
    let (garmin, _state, c) = setup().await;
    *garmin.days.lock().unwrap() = vec![summary(1, json!(9000), json!(52))];
    *garmin.weighings.lock().unwrap() = vec![weighing(1, 7, 70.0)];
    health_tile(&c, "steps", false, Some("{steps}")).await;
    health_tile(&c, "weight", false, Some("[lb_av]")).await;
    health_tile(&c, "heart_rate", false, Some("/min")).await;
    health_tile(&c, "miles", false, Some("[mi_i]")).await;
    let mut acc = account(&c).await;
    for (tile, what) in [
        ("steps", "steps"),
        ("weight", "weight"),
        ("heart_rate", "resting_heart_rate"),
        ("miles", "running"),
    ] {
        link(&c, &acc, tile, json!({ "what": what })).await;
        acc = settled(&c, &acc).await;
    }
    for (tile, expected) in [
        ("steps", 9000.0),
        ("weight", 154.3),
        ("heart_rate", 52.0),
        ("miles", 6.21),
    ] {
        let found = events(&c, tile).await;
        assert!(!found.is_empty(), "{tile}");
        assert_eq!(value(&found[0]), expected, "{tile}");
    }
}

/// Asks to read the whole history of a link again, and waits for the reading.
async fn read_history_again(c: &Client, acc: &Value, link: &Value) -> Value {
    let path = format!(
        "/api/v1/connectors/garmin/links/{}/reimport",
        link["id"].as_str().unwrap()
    );
    let (s, v, _) = c.req("POST", &path, None, None).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    settled(c, acc).await
}

/// Changes events as a device does, over what the server wrote.
async fn edit(c: &Client, events: Vec<Value>) {
    let now = format!(
        "{:013}-0000-dev1",
        chrono::Utc::now().timestamp_millis() + 1
    );
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let events: Vec<Value> = events
        .into_iter()
        .map(|mut e| {
            e["updated_at"] = json!(now);
            e
        })
        .collect();
    let push = json!({ "changes": { "event": events } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

#[tokio::test]
async fn reading_the_history_again_completes_the_events_of_the_tile() {
    let (_garmin, _state, c) = setup().await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    let mut runs = events(&c, "run").await;
    let ids: Vec<Value> = runs.iter().map(|e| e["id"].clone()).collect();
    // One lost all its values, one has a distance typed over and a note, one is in the trash.
    runs[0]["measures"] = Value::Null;
    runs[1]["measures"] = json!(json!({ "km": 9.5 }).to_string());
    runs[1]["note"] = json!("My own note");
    runs[2]["deleted_at"] = json!("2026-12-31T10:00:00.000Z");
    edit(&c, runs).await;

    // An ordinary reading leaves them as they are.
    let acc = sync(&c, &acc).await;
    assert_eq!(events(&c, "run").await[0]["measures"], Value::Null);

    let acc = read_history_again(&c, &acc, &l).await;
    assert_eq!(acc["last_error"], Value::Null, "{acc}");
    let after = events(&c, "run").await;
    assert_eq!(
        after.iter().map(|e| e["id"].clone()).collect::<Vec<_>>(),
        ids[..2],
        "the same events, and the trash stays the trash"
    );
    let measures =
        |e: &Value| -> Value { serde_json::from_str(e["measures"].as_str().unwrap()).unwrap() };
    assert_eq!(
        measures(&after[0]),
        json!({ "km": 10.0, "min": 50.0, "up": 120.0 })
    );
    assert_eq!(
        measures(&after[1]),
        json!({ "km": 9.5, "min": 50.0, "up": 120.0 })
    );
    assert_eq!(after[1]["note"], "My own note");

    // Asked once, done once: what is cleared afterwards stays so.
    let mut first = after[0].clone();
    first["measures"] = Value::Null;
    edit(&c, vec![first]).await;
    sync(&c, &acc).await;
    assert_eq!(events(&c, "run").await[0]["measures"], Value::Null);
}

#[tokio::test]
async fn a_health_history_asked_again_is_completed_even_when_it_is_cut_short() {
    let (garmin, _state, c) = setup().await;
    *garmin.weighings.lock().unwrap() = vec![weighing(1, 7, 71.0), weighing(40, 7, 72.0)];
    health_tile(&c, "weight", false, Some("kg")).await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "weight", json!({ "what": "weight" })).await;
    let acc = settled(&c, &acc).await;
    let mut all = events(&c, "weight").await;
    assert_eq!(all.len(), 2);
    for e in &mut all {
        e["measures"] = Value::Null;
    }
    edit(&c, all).await;
    // The second stretch of days fails: the older weighing waits for the next reading.
    *garmin.broken.lock().unwrap() = Some((format!("/{}", day(31)), StatusCode::BAD_GATEWAY));
    let acc = read_history_again(&c, &acc, &l).await;
    let after = events(&c, "weight").await;
    assert_eq!(
        (&after[0]["measures"], value(&after[1])),
        (&Value::Null, 71.0)
    );
    *garmin.broken.lock().unwrap() = None;
    sync(&c, &acc).await;
    let kilos: Vec<f64> = events(&c, "weight").await.iter().map(value).collect();
    assert_eq!(kilos, [72.0, 71.0]);
}

#[tokio::test]
async fn reading_the_history_again_brings_nothing_deleted_back() {
    let (garmin, _state, c) = setup().await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "run", json!({})).await;
    let acc = settled(&c, &acc).await;
    let gone = events(&c, "run").await.remove(0);
    let erased = json!({ "id": gone["id"], "tbl": "event", "updated_at": "9999999999999-0000-dev1", "device_id": "dev1" });
    let push = json!({ "changes": { "purge": [erased] } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    // One that this tile holds no sign of, as after a merge that left it in the trash of the other
    // tile; and one that an ordinary reading would bring.
    garmin
        .activities
        .lock()
        .unwrap()
        .extend([activity(90, "running", 200), activity(91, "running", 0)]);
    read_history_again(&c, &acc, &l).await;
    let names: Vec<Value> = events(&c, "run")
        .await
        .iter()
        .map(|e| e["note"].clone())
        .collect();
    assert!(names.contains(&json!("Outing 91")), "{names:?}");
    assert!(!names.contains(&json!("Outing 90")), "{names:?}");
    assert!(!names.contains(&gone["note"]), "{names:?}");
}

#[tokio::test]
async fn reading_the_history_again_gives_an_end_only_to_events_that_did_not_move() {
    let (_garmin, _state, c) = setup().await;
    health_tile(&c, "outing", true, Some("km")).await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "outing", json!({})).await;
    let acc = settled(&c, &acc).await;
    let mut all = events(&c, "outing").await;
    let end = all[0]["ended_at"].clone();
    assert!(end.is_string());
    for e in &mut all {
        e["ended_at"] = Value::Null;
    }
    let still = all[0]["id"].clone();
    all[1]["occurred_at"] = json!("2026-12-31T10:00:00.000Z");
    let moved = all[1]["id"].clone();
    // The device that wrote them has a clock well ahead of the server's.
    let ahead = format!(
        "{:013}-0000-dev1",
        chrono::Utc::now().timestamp_millis() + 50_000
    );
    for e in &mut all {
        e["updated_at"] = json!(ahead);
    }
    let push = json!({ "changes": { "event": all } });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    read_history_again(&c, &acc, &l).await;
    let after = events(&c, "outing").await;
    let end_of = |id: &Value| after.iter().find(|e| e["id"] == *id).unwrap()["ended_at"].clone();
    assert_eq!(end_of(&still), end);
    assert_eq!(end_of(&moved), Value::Null);
}

#[tokio::test]
async fn an_old_health_value_typed_over_stays_when_garmin_changed_its_own() {
    let (garmin, _state, c) = setup().await;
    *garmin.weighings.lock().unwrap() = vec![weighing(40, 7, 72.0)];
    health_tile(&c, "weight", false, Some("kg")).await;
    let acc = account(&c).await;
    let l = link(&c, &acc, "weight", json!({ "what": "weight" })).await;
    let acc = settled(&c, &acc).await;
    let mut mine = events(&c, "weight").await;
    let measures = mine[0]["measures"].as_str().unwrap().replace("72", "70");
    mine[0]["measures"] = json!(measures);
    edit(&c, mine).await;
    *garmin.weighings.lock().unwrap() = vec![weighing(40, 7, 75.0), weighing(60, 7, 80.0)];
    read_history_again(&c, &acc, &l).await;
    let kilos: Vec<f64> = events(&c, "weight").await.iter().map(value).collect();
    assert_eq!(kilos, [70.0], "nothing replaced, nothing added to the past");
}
