//! Calendars read over HTTPS through the generic accounts of `accounts.rs`: a published link and a
//! CalDAV account, from fake servers.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::Router;
use base64::Engine;
use common::contract::{self, Live, More, Subject};
use common::https::Server;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;

fn ics(events: &[(&str, &str, &str)]) -> String {
    let mut s = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Gigs\r\n");
    for (uid, start, summary) in events {
        s += &format!("BEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:{start}\r\nDTEND:{start}\r\nSUMMARY:{summary}\r\nLOCATION:Arena\r\nEND:VEVENT\r\n");
    }
    s + "END:VCALENDAR\r\n"
}

const PAST: &str = "20250101T200000Z";
const FUTURE: &str = "20990101T200000Z";

fn multistatus(body: &str) -> Response {
    (
        StatusCode::MULTI_STATUS,
        [("content-type", "application/xml")],
        format!(r#"<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">{body}</d:multistatus>"#),
    )
        .into_response()
}

/// The user and password of a request, if any.
fn user(headers: &HeaderMap) -> Option<(String, String)> {
    let raw = headers
        .get("authorization")?
        .to_str()
        .ok()?
        .strip_prefix("Basic ")?;
    let plain =
        String::from_utf8(base64::engine::general_purpose::STANDARD.decode(raw).ok()?).ok()?;
    let (u, p) = plain.split_once(':')?;
    Some((u.into(), p.into()))
}

/// A CalDAV server: `alex` answers on the root, `wk` only on /.well-known/caldav; the principals of
/// `lan` and `plain` are addresses that must not be requested.
async fn dav(req: Request) -> Response {
    let Some((name, pass)) = user(req.headers()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if pass != "app-pw" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let at = match name.as_str() {
        "lan" => "https://127.0.0.1",
        "plain" => "http://dav.example.org",
        _ => "",
    };
    let principal = format!(
        r#"<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>{at}/principals/{name}/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>"#
    );
    match (req.method().as_str(), req.uri().path()) {
        ("PROPFIND", "/") if name == "wk" => StatusCode::NOT_FOUND.into_response(),
        ("PROPFIND", "/" | "/.well-known/caldav") => multistatus(&principal),
        ("PROPFIND", p) if p.starts_with("/principals/") => multistatus(
            r#"<d:response><d:href>/p/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/cal/</d:href></c:calendar-home-set></d:prop></d:propstat></d:response>"#,
        ),
        ("PROPFIND", "/cal/") => multistatus(concat!(
            r#"<d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>"#,
            r#"<d:response><d:href>/cal/work/</d:href><d:propstat><d:prop><d:displayname>Work</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><a:calendar-color>#FF0000FF</a:calendar-color></d:prop></d:propstat></d:response>"#,
            r#"<d:response><d:href>/cal/todo/</d:href><d:propstat><d:prop><d:displayname>Tasks</d:displayname><d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>"#,
            r#"<d:response><d:href>/cal/shared-home/</d:href><d:propstat><d:prop><d:displayname></d:displayname><d:resourcetype><c:calendar/></d:resourcetype></d:prop></d:propstat></d:response>"#,
            r#"<d:response><d:propstat/></d:response>"#,
        )),
        ("REPORT", "/cal/work/") => multistatus(&format!(
            r#"<d:response><d:href>/cal/work/1.ics</d:href><d:propstat><d:prop><c:calendar-data>{}</c:calendar-data></d:prop></d:propstat></d:response><d:response><d:href>/cal/work/2.ics</d:href><d:propstat><d:prop><c:calendar-data><![CDATA[{}]]></c:calendar-data></d:prop></d:propstat></d:response><d:response><d:propstat><d:prop><c:calendar-data>  </c:calendar-data></d:prop></d:propstat></d:response>"#,
            ics(&[("w1", PAST, "Standup")]),
            ics(&[("w2", FUTURE, "Review")]),
        )),
        ("PROPFIND", "/broken/") => (StatusCode::MULTI_STATUS, "<not xml").into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn calendars() -> Server {
    calendars_on(|app| app).await
}

/// The same, changed by `wrap`.
async fn calendars_on(wrap: impl FnOnce(Router) -> Router) -> Server {
    let app = Router::new()
        .route(
            "/pub/gigs.ics",
            get(|| async {
                ics(&[
                    ("g1", PAST, "Old show"),
                    ("g2", FUTURE, "Big show"),
                    ("g3", FUTURE, "Small gig"),
                ])
            }),
        )
        .route("/pub/page", get(|| async { "<html>not a calendar</html>" }))
        .route("/pub/gone", get(|| async { StatusCode::GONE }))
        .route("/pub/oops", get(|| async { StatusCode::BAD_GATEWAY }))
        .fallback(any(dav));
    Server::start(wrap(app)).await
}

async fn signed_in(server: &Server) -> (lifelog_server::AppState, Client) {
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let push = json!({ "changes": { "tile": [
        tile("t1", "Shows", "1795600000000-0000-dev1"),
        tile("t2", "Other", "1795600000000-0000-dev1"),
    ] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (state, c)
}

const ACCOUNTS: &str = "/api/v1/connectors/calendar/accounts";
const LINKS: &str = "/api/v1/connectors/calendar/links";

async fn post(c: &Client, uri: &str, body: Value) -> (StatusCode, Value) {
    let (s, v, _) = c.req("POST", uri, Some(body), None).await;
    (s, v)
}

async fn patch(c: &Client, uri: &str, body: Value) -> (StatusCode, Value) {
    let (s, v, _) = c.req("PATCH", uri, Some(body), None).await;
    (s, v)
}

async fn delete(c: &Client, uri: &str) -> (StatusCode, Value) {
    let (s, v, _) = c.req("DELETE", uri, None, None).await;
    (s, v)
}

/// The account as the app lists it (with its links), once its reading ended: not running, read at
/// least once, and every link read (or the reading failed).
async fn settled(c: &Client, id: &str, links: usize) -> Value {
    for _ in 0..300 {
        let (_, v, _) = c.req("GET", ACCOUNTS, None, None).await;
        let a = v["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == id)
            .cloned()
            .expect("account listed");
        let n = a["links"].as_array().unwrap().len();
        if a["syncing"] == false
            && !a["last_sync_at"].is_null()
            && n == links
            && (a["stats"]["links"] == links || !a["last_error"].is_null())
        {
            return a;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

/// Waits for a reading after `since` (the account's last reading time before) to end.
async fn read_after(c: &Client, id: &str, links: usize, since: &Value) -> Value {
    for _ in 0..300 {
        let a = settled(c, id, links).await;
        if a["last_sync_at"] != *since {
            return a;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read again");
}

/// Adds an account in the general settings and returns it once its first reading ended.
async fn account(c: &Client, body: Value) -> Value {
    let (s, v) = post(c, ACCOUNTS, body).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    settled(c, v["account"]["id"].as_str().unwrap(), 0).await
}

fn published(server: &Server, path: &str) -> Value {
    json!({ "service": "link", "url": server.url("cal.example.org", path) })
}

fn caldav(server: &Server, user: &str, pw: &str) -> Value {
    json!({ "service": "other", "server": server.url("dav.example.org", "/"), "username": user, "password": pw })
}

/// Links a calendar of an account to a tile; returns the account once every link was read, with
/// the new link under `link`.
async fn link(c: &Client, tile: &str, account: &Value, settings: Value) -> Value {
    let id = account["id"].as_str().unwrap();
    let n = account["links"].as_array().map_or(0, Vec::len);
    let (s, v) = post(
        c,
        LINKS,
        json!({ "tile_id": tile, "account_id": id, "settings": settings }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let mut a = settled(c, id, n + 1).await;
    a["link"] = v["link"].clone();
    a
}

fn lid(a: &Value) -> String {
    a["link"]["id"].as_str().unwrap().to_string()
}

/// Raw events of the tile, as the app pulls them, and the ids purged.
async fn raw(c: &Client, tile: &str) -> (Vec<Value>, Vec<String>) {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let events = v["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["tile_id"] == tile)
        .cloned()
        .collect();
    let purged = v["changes"]["purge"]
        .as_array()
        .map(|p| {
            p.iter()
                .map(|p| p["id"].as_str().unwrap().to_string())
                .collect()
        })
        .unwrap_or_default();
    (events, purged)
}

/// Notes of the live events of a tile, sorted.
async fn notes(c: &Client, tile: &str) -> Vec<String> {
    let mut out: Vec<String> = raw(c, tile)
        .await
        .0
        .iter()
        .filter(|e| e["deleted_at"].is_null())
        .map(|e| e["note"].as_str().unwrap_or("").to_string())
        .collect();
    out.sort();
    out
}

#[tokio::test]
async fn published_link() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let link_url = server
        .url("cal.example.org", "/pub/gigs.ics")
        .replace("https://", "webcal://");
    // A password typed before switching to a link is not kept.
    let acc = account(
        &c,
        json!({ "service": "link", "url": link_url, "password": "stray" }),
    )
    .await;
    // Named after the calendar; the address is a secret that stays on the server.
    assert_eq!(acc["name"], "Gigs");
    assert_eq!(acc["stored"], json!(["url"]));
    assert!(acc.get("secret").is_none() && !acc.to_string().contains("pub/gigs.ics"));

    // It is one calendar: the account offers it as its only stream.
    let (s, v, _) = c
        .req(
            "GET",
            &format!("{ACCOUNTS}/{}/streams", acc["id"].as_str().unwrap()),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["streams"][0]["settings"]["name"], "Gigs");
    let settings = v["streams"][0]["settings"].clone();

    let a = link(&c, "t1", &acc, settings).await;
    assert!(a["last_error"].is_null(), "{a}");
    assert_eq!(a["stats"]["added"], 3);
    assert_eq!(a["stats"]["upcoming"], 2);
    assert_eq!(notes(&c, "t1").await.len(), 3);

    let acc_id = acc["id"].as_str().unwrap();
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["added"], 0);
    // The diagnostic panel lists the calendar read, with its figures.
    let (_, d, _) = c
        .req(
            "GET",
            &format!("{ACCOUNTS}/{acc_id}/diagnostics"),
            None,
            None,
        )
        .await;
    let feed = &d["readings"][0]["details"]["feeds"]["items"][0];
    assert_eq!(feed["label"], "Gigs", "{d}");
    assert!(feed["sub"].as_str().unwrap().contains("2 upcoming"), "{d}");
    assert_eq!(
        post(&c, &format!("{ACCOUNTS}/nope/sync"), json!({}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        delete(&c, &format!("{LINKS}/nope")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/nope")).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn the_settings_of_a_linked_calendar_can_be_changed() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let a = link(
        &c,
        "t1",
        &acc,
        json!({ "calendar": "link", "name": "Gigs" }),
    )
    .await;
    let l = &a["link"];
    assert_eq!(l["settings"]["include_past"], true);
    assert!(l["settings"]["title_filter"].is_null());
    assert_eq!(l["settings"]["name"], "Gigs");
    let uri = format!("{LINKS}/{}/settings", lid(&a));

    let (s, v) = patch(
        &c,
        &uri,
        json!({ "include_past": false, "title_filter": " Show ", "calendar": "link", "name": "Gigs" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["link"]["settings"]["include_past"], false);
    assert_eq!(v["link"]["settings"]["title_filter"], "Show");
    // An empty filter takes everything again; past events are back by default.
    let (_, v) = patch(
        &c,
        &uri,
        json!({ "title_filter": "  ", "calendar": "link" }),
    )
    .await;
    assert_eq!(v["link"]["settings"]["include_past"], true);
    assert!(v["link"]["settings"]["title_filter"].is_null());
    // Wrong types are refused, and nothing is stored.
    let (s, _) = patch(&c, &uri, json!({ "include_past": "no" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = patch(&c, &format!("{LINKS}/nope/settings"), json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_reimport_rebuilds_what_the_calendar_brought() {
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let a = link(
        &c,
        "t1",
        &acc,
        json!({ "calendar": "link", "name": "Gigs" }),
    )
    .await;
    let (feed, acc_id) = (lid(&a), acc["id"].as_str().unwrap().to_string());
    assert_eq!(notes(&c, "t1").await.len(), 3);

    // The user trashes everything it brought, and an entry stays that the calendar lost.
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    assert_eq!(
        state
            .trash_sourced(uid, Some("t1"), |_| true)
            .await
            .unwrap(),
        3
    );
    let mut gone = event("gone", "t1", "1795600000001-0000-dev1");
    gone["note"] = json!("Cancelled show");
    gone["source"] = json!(
        json!({ "calendar": acc_id, "feed": feed, "cal": "Gigs", "uid": "gone" }).to_string()
    );
    let mut by_hand = event("by-hand", "t1", "1795600000002-0000-dev1");
    by_hand["note"] = json!("Typed");
    let push = json!({ "changes": { "event": [gone, by_hand] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(notes(&c, "t1").await, ["Cancelled show", "Typed"]);

    // A normal reading leaves the trash alone.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["added"], 0);
    assert_eq!(notes(&c, "t1").await, ["Cancelled show", "Typed"]);

    // A reimport brings it back, erases what the calendar lost, and keeps what was typed.
    let (s, v) = post(&c, &format!("{LINKS}/{feed}/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert!(a["last_error"].is_null(), "{a}");
    let n = notes(&c, "t1").await;
    assert_eq!(n.len(), 4, "{n:?}");
    assert!(n.contains(&"Typed".to_string()) && !n.contains(&"Cancelled show".to_string()));
    assert_eq!(raw(&c, "t1").await.1, ["gone"]);

    // Again: nothing to change.
    let (_, _) = post(&c, &format!("{LINKS}/{feed}/reimport"), json!({})).await;
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(notes(&c, "t1").await.len(), 4);
    assert_eq!(a["stats"]["added"], 0);
    let (s, _) = post(&c, &format!("{LINKS}/nope/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn erased_events_are_remembered_until_a_reimport() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let a = link(
        &c,
        "t1",
        &acc,
        json!({ "calendar": "link", "name": "Gigs" }),
    )
    .await;
    let (feed, acc_id) = (lid(&a), acc["id"].as_str().unwrap().to_string());
    let (events, _) = raw(&c, "t1").await;
    let big = events
        .iter()
        .find(|e| e["note"].as_str().unwrap().starts_with("Big show"))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // The user erases it for good: the calendar remembers, and says so.
    let purge = json!({ "changes": { "purge": [{ "id": big, "tbl": "event", "updated_at": "1795600000001-0000-dev1", "device_id": "dev1" }] } });
    c.req("POST", "/api/v1/changes", Some(purge), None).await;
    let (_, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["erased"], 1, "{a}");
    assert_eq!(a["stats"]["added"], 0);
    assert_eq!(notes(&c, "t1").await.len(), 2);

    // A reimport forgets it: back once, under another id.
    let (_, _) = post(&c, &format!("{LINKS}/{feed}/reimport"), json!({})).await;
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["erased"], 0, "{a}");
    assert_eq!(notes(&c, "t1").await.len(), 3);
    assert!(raw(&c, "t1")
        .await
        .0
        .iter()
        .all(|e| e["id"] != big.as_str()));
    let (_, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(
        (a["stats"]["added"].clone(), a["stats"]["erased"].clone()),
        (json!(0), json!(0))
    );
    assert_eq!(notes(&c, "t1").await.len(), 3);
}

#[tokio::test]
async fn link_errors() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    for (path, why, code) in [
        ("/pub/page", "pas un calendrier", "calendar.not_ics"),
        ("/pub/gone", "introuvable", "calendar.not_found"),
        ("/pub/oops", "502", "calendar.status"),
        ("/missing", "accès refusé", "calendar.access_refused"),
    ] {
        let (s, v) = post(&c, ACCOUNTS, published(&server, path)).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{path}");
        let _ = why;
        assert_eq!(v["code"], code, "{path}: {v}");
        if code == "calendar.status" {
            assert_eq!(v["args"]["status"], 502, "{v}");
        }
    }
    // A plain `http://` address is refused with its own code.
    let (_, v) = post(
        &c,
        ACCOUNTS,
        json!({ "service": "link", "url": "http://cal.example.org/x.ics" }),
    )
    .await;
    assert_eq!(v["code"], "url.bad_scheme", "{v}");
    // Nothing listens there; the app builds its sentence from the step and the reason.
    let (s, v) = post(
        &c,
        ACCOUNTS,
        json!({ "service": "link", "url": "https://cal.example.org:1/x.ics" }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(
        (
            v["code"].as_str(),
            v["args"]["step"].as_str(),
            v["args"]["why"].as_str()
        ),
        (Some("calendar.network"), Some("fetch"), Some("connect")),
        "{v}"
    );
    // The address is required for a link, the server for another service.
    assert_eq!(
        post(&c, ACCOUNTS, json!({ "service": "link" })).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        post(
            &c,
            ACCOUNTS,
            json!({ "service": "other", "username": "a", "password": "b" })
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn caldav_account() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;

    let mut ids = vec![];
    for user in ["alex", "wk"] {
        let acc = account(&c, caldav(&server, user, "app-pw")).await;
        assert_eq!(acc["name"], format!("{user} · dav.example.org"));
        assert_eq!(acc["stored"], json!(["password"]));
        assert!(!acc.to_string().contains("app-pw"));
        let acc_id = acc["id"].as_str().unwrap().to_string();
        let (s, v, _) = c
            .req("GET", &format!("{ACCOUNTS}/{acc_id}/streams"), None, None)
            .await;
        assert_eq!(s, StatusCode::OK, "{user}: {v}");
        let names: Vec<_> = v["streams"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["shared-home", "Work"], "{user}");
        // A calendar is identified by its address, and carries its name for the link.
        assert_eq!(
            v["streams"][1]["settings"],
            json!({ "calendar": server.url("dav.example.org", "/cal/work/"), "name": "Work" })
        );
        ids.push(acc_id);
    }
    let alex = ids[0].clone();

    let (s, v) = post(&c, ACCOUNTS, caldav(&server, "alex", "wrong")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(
        v["error"].as_str().unwrap().contains("access refused"),
        "{v}"
    );
    let (s, _) = post(
        &c,
        ACCOUNTS,
        json!({ "service": "other", "server": "https://localhost/", "username": "a", "password": "b" }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = c
        .req("GET", &format!("{ACCOUNTS}/nope/streams"), None, None)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // A calendar must be picked for an account that has several.
    let (s, v) = post(
        &c,
        LINKS,
        json!({ "tile_id": "t1", "account_id": alex, "settings": {} }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "calendar.pick_one");

    // Past events left out: only the future one comes.
    let acc = settled(&c, &alex, 0).await;
    let work = json!({ "calendar": server.url("dav.example.org", "/cal/work/"), "name": "Work", "include_past": false });
    let a = link(&c, "t1", &acc, work).await;
    assert!(a["last_error"].is_null(), "{a}");
    assert_eq!(notes(&c, "t1").await, ["Review · Arena"]);

    // A calendar that is gone: the error is kept on the account.
    let gone = json!({ "calendar": server.url("dav.example.org", "/cal/nope/"), "name": "Nope" });
    let a = link(&c, "t2", &a, gone).await;
    assert!(
        a["last_error"].as_str().unwrap().contains("not found"),
        "{a}"
    );

    // Removing the account unlinks its calendars, and keeps their events.
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{alex}")).await.0,
        StatusCode::OK
    );
    let (_, v, _) = c.req("GET", LINKS, None, None).await;
    assert_eq!(v["links"], json!([]));
    assert_eq!(notes(&c, "t1").await, ["Review · Arena"]);
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{alex}")).await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn caldav_without_calendars() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    // A server that answers but knows no principal.
    let (s, v) = post(
        &c,
        ACCOUNTS,
        json!({ "service": "other", "server": server.url("dav.example.org", "/broken/"), "username": "alex", "password": "app-pw" }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

#[tokio::test]
async fn caldav_principal_on_a_refused_address() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    for (user, code) in [("lan", "url.local_refused"), ("plain", "url.bad_scheme")] {
        let (s, v) = post(&c, ACCOUNTS, caldav(&server, user, "app-pw")).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{user}: {v}");
        assert_eq!(v["code"], code, "{user}: {v}");
    }
}

#[tokio::test]
async fn a_tile_follows_calendars_or_forges_not_both() {
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    // A forge link already on the tile.
    let forge = state
        .db
        .insert_connector_account(uid, "forge", "GitHub · me", &serde_json::Map::new(), None)
        .await
        .unwrap();
    state
        .db
        .insert_connector_link(uid, &forge.id, "forge", "t1", &serde_json::Map::new())
        .await
        .unwrap();
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let (s, v) = post(
        &c,
        LINKS,
        json!({ "tile_id": "t1", "account_id": acc["id"], "settings": { "calendar": "link" } }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "forge.tile_follows");
}

#[tokio::test]
async fn calendar_routes_need_a_session() {
    let server = calendars().await;
    let (state, _) = signed_in(&server).await;
    let mut c = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", ACCOUNTS.to_string()),
        ("POST", ACCOUNTS.to_string()),
        ("GET", format!("{ACCOUNTS}/x/streams")),
        ("POST", format!("{ACCOUNTS}/x/sync")),
        ("DELETE", format!("{ACCOUNTS}/x")),
        ("POST", LINKS.to_string()),
        ("PATCH", format!("{LINKS}/x/settings")),
        ("POST", format!("{LINKS}/x/reimport")),
    ] {
        let body = (m == "POST" || m == "PATCH").then(|| json!({ "service": "link", "url": "" }));
        assert_eq!(
            c.send(m, &uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn the_engine_reads_calendar_accounts_one_at_a_time() {
    use lifelog_server::accounts::Generic;
    use lifelog_server::calendar::Calendar;
    use lifelog_server::connector::{round, Live};
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let id = acc["id"].as_str().unwrap().to_string();
    link(
        &c,
        "t1",
        &acc,
        json!({ "calendar": "link", "name": "Gigs" }),
    )
    .await;
    let live = Generic::<Calendar>::new();
    assert_eq!(live.accounts(&state).await.unwrap(), vec![id.clone()]);
    // A round reads it again: nothing new, nothing shown as failing.
    round(&state, &live).await;
    assert!(!state.engine.running("calendar", &id));
    // While a reading runs, another one waits its turn and the loop skips it quietly.
    let guard = state.engine.guard("calendar", &id).unwrap();
    live.sync(&state, &id).await.unwrap();
    drop(guard);
    live.sync(&state, "nope").await.unwrap();
    // Removing the account ends the wait of a failing one.
    state.engine.record("calendar", &id, false);
    state.engine.record("calendar", &id, false);
    assert!(!state.engine.due("calendar", &id));
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{id}")).await.0,
        StatusCode::OK
    );
    assert!(state.engine.due("calendar", &id));
}

#[tokio::test]
async fn events_that_followed_a_merged_tile_are_not_read_twice() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let a = link(
        &c,
        "t1",
        &acc,
        json!({ "calendar": "link", "name": "Gigs" }),
    )
    .await;
    let (feed, acc_id) = (lid(&a), acc["id"].as_str().unwrap().to_string());

    // The app moves the events with their ids, then the links; the merged tile is erased later on.
    let (mut moved, _) = raw(&c, "t1").await;
    assert_eq!(moved.len(), 3);
    for e in &mut moved {
        e["tile_id"] = json!("t2");
        e["updated_at"] = json!("9000000000000-0000-dev1");
    }
    let ids = |v: &[Value]| {
        let mut ids: Vec<_> = v.iter().map(|e| e["id"].to_string()).collect();
        ids.sort();
        ids
    };
    let kept = ids(&moved);
    let push = json!({ "changes": { "event": moved } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let body = json!({ "target": "t2", "sources": ["t1"] });
    let (s, v) = post(&c, "/api/v1/tiles/merge-links", body).await;
    assert_eq!((s, &v["moved"]), (StatusCode::OK, &json!(1)), "{v}");
    let purge = json!({ "changes": { "purge": [{ "id": "t1", "tbl": "tile", "updated_at": "9000000000000-0001-dev1", "device_id": "dev1" }] } });
    c.req("POST", "/api/v1/changes", Some(purge), None).await;

    // A reading, then a reimport, find them where they are.
    post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(
        (&a["stats"]["added"], &a["stats"]["removed"]),
        (&json!(0), &json!(0)),
        "{a}"
    );
    assert_eq!(ids(&raw(&c, "t2").await.0), kept);
    post(&c, &format!("{LINKS}/{feed}/reimport"), json!({})).await;
    read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    let (events, purged) = raw(&c, "t2").await;
    assert_eq!(ids(&events), kept);
    assert!(events.iter().all(|e| e["deleted_at"].is_null()));
    assert_eq!(purged, ["t1"]);
}

#[tokio::test]
async fn after_a_merge_each_calendar_keeps_the_event_it_brought() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let push = json!({ "changes": { "tile": [tile("t3", "Both", "1795600000000-0000-dev1")] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    // The same calendar through two accounts: the same events, each account on its own tile.
    let mut accounts = vec![];
    for t in ["t1", "t2"] {
        let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
        let settings = json!({ "calendar": "link", "name": "Gigs" });
        accounts.push(link(&c, t, &acc, settings).await);
    }
    let mut moved = raw(&c, "t1").await.0;
    moved.extend(raw(&c, "t2").await.0);
    assert_eq!(moved.len(), 6);
    for e in &mut moved {
        e["tile_id"] = json!("t3");
        e["updated_at"] = json!("9000000000000-0000-dev1");
    }
    let by_id = |v: Vec<Value>| {
        v.iter()
            .map(|e| (e["id"].to_string(), e["source"].to_string()))
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    let kept = by_id(moved.clone());
    let push = json!({ "changes": { "event": moved } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    let body = json!({ "target": "t3", "sources": ["t1", "t2"] });
    let (_, v) = post(&c, "/api/v1/tiles/merge-links", body).await;
    assert_eq!(v["moved"], 2, "{v}");

    for a in &accounts {
        let id = a["id"].as_str().unwrap();
        post(&c, &format!("{ACCOUNTS}/{id}/sync"), json!({})).await;
        let a = read_after(&c, id, 1, &a["last_sync_at"]).await;
        assert_eq!(
            (&a["stats"]["added"], &a["stats"]["removed"]),
            (&json!(0), &json!(0)),
            "{a}"
        );
    }
    let (events, _) = raw(&c, "t3").await;
    assert!(events.iter().all(|e| e["deleted_at"].is_null()));
    assert_eq!(by_id(events), kept);
}

#[tokio::test]
async fn the_password_of_an_account_is_replaced() {
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let (s, v) = post(&c, ACCOUNTS, caldav(&server, "alex", "app-pw")).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let path = format!("{ACCOUNTS}/{}", v["account"]["id"].as_str().unwrap());
    let (s, v) = patch(&c, &path, json!({ "password": "wrong" })).await;
    assert_eq!(
        (s, &v["code"]),
        (StatusCode::BAD_REQUEST, &json!("calendar.access_refused")),
        "{v}"
    );
    // The address of a published link is not a secret of this account.
    let (s, _) = patch(&c, &path, json!({ "url": "https://cal.example.org/x.ics" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = patch(&c, &path, json!({ "password": "app-pw" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["stored"], json!(["password"]));
    // Also when the old one cannot be opened (the server's own key was lost).
    sqlx::query("UPDATE connector_account SET secret = 'unreadable'")
        .execute(&state.db.pool)
        .await
        .unwrap();
    let (s, v) = patch(&c, &path, json!({ "password": "app-pw" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["account"]["stored"], json!(["password"]));
    let (s, _) = patch(&c, &format!("{ACCOUNTS}/nope"), json!({ "password": "x" })).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

/// A published calendar for the rules every connector follows (`common/contract.rs`).
struct Contract {
    more: More,
    account: contract::Account,
    _server: Server,
}

impl Subject for Contract {
    const ID: &'static str = "calendar";

    async fn start() -> (Self, Client) {
        let more = More::default();
        let server = calendars_on(|app| {
            more.over(app, |req| {
                (req.uri().path() == "/pub/gigs.ics").then(|| {
                    ics(&[
                        ("g1", PAST, "Old show"),
                        ("g2", FUTURE, "Big show"),
                        ("g3", FUTURE, "Small gig"),
                        ("g4", FUTURE, "New gig"),
                    ])
                    .into_response()
                })
            })
        })
        .await;
        let (_state, c) = signed_in(&server).await;
        let form = published(&server, "/pub/gigs.ics");
        let account = contract::Account::add(&c, Self::ID, form).await;
        let s = Contract {
            more,
            account,
            _server: server,
        };
        (s, c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        let settings = json!({ "calendar": "link", "name": "Gigs" });
        self.account.link(c, tile, settings).await;
    }
    async fn read_again(&self, c: &Client, _tile: &str) {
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
        (
            json!({ "calendar": "link", "name": "Gigs", "title_filter": "nothing" }),
            json!({ "calendar": "link", "name": "Gigs" }),
        )
    }
}

contract!(Contract, live);

/// SEC-12: a person who asks for a reading during each reading of their account keeps only that
/// account busy, not the round that reads everybody's.
#[tokio::test]
async fn a_round_does_not_wait_for_the_readings_asked_meanwhile() {
    use lifelog_server::accounts::Generic;
    use lifelog_server::calendar::Calendar;
    use lifelog_server::connector::round;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, OnceLock};

    // Once set, every request of a reading asks for another reading of the account.
    #[derive(Clone, Default)]
    struct Asker {
        account: Arc<OnceLock<(lifelog_server::AppState, String)>>,
        on: Arc<AtomicBool>,
        requests: Arc<AtomicUsize>,
    }
    async fn ask(
        axum::extract::State(asker): axum::extract::State<Asker>,
        req: Request,
        next: axum::middleware::Next,
    ) -> Response {
        if asker.on.load(Ordering::SeqCst) {
            asker.requests.fetch_add(1, Ordering::SeqCst);
            let (state, id) = asker.account.get().unwrap();
            state.engine.ask("calendar", id);
        }
        next.run(req).await
    }

    let asker = Asker::default();
    let layer = axum::middleware::from_fn_with_state(asker.clone(), ask);
    let server = calendars_on(|app| app.layer(layer)).await;
    let (state, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let id = acc["id"].as_str().unwrap().to_string();
    let settings = json!({ "calendar": "link", "name": "Gigs" });
    link(&c, "t1", &acc, settings).await;
    let idle = || async {
        while state.engine.running("calendar", &id) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let limit = Duration::from_secs(20);
    tokio::time::timeout(limit, idle()).await.unwrap();
    let _ = asker.account.set((state.clone(), id.clone()));
    asker.on.store(true, Ordering::SeqCst);
    tokio::time::timeout(limit, round(&state, &Generic::<Calendar>::new()))
        .await
        .expect("the round ends");
    // The reading asked for is not lost: it goes on, on its own.
    let before = asker.requests.load(Ordering::SeqCst);
    let more = async {
        while asker.requests.load(Ordering::SeqCst) <= before {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(limit, more).await.expect("read again");
    asker.on.store(false, Ordering::SeqCst);
    tokio::time::timeout(limit, idle()).await.expect("ends");
}

/// The secrets replaced while a round reads the account are the ones of the reading that follows.
#[tokio::test]
async fn the_reading_after_a_round_uses_the_new_secrets() {
    use lifelog_server::accounts::Generic;
    use lifelog_server::calendar::Calendar;
    use lifelog_server::connector::round;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::sync::Notify;

    let (hold, reached, go) = (
        Arc::new(AtomicBool::new(false)),
        Arc::new(Notify::new()),
        Arc::new(Notify::new()),
    );
    let read_new = Arc::new(AtomicUsize::new(0));
    let old = {
        let (hold, reached, go) = (hold.clone(), reached.clone(), go.clone());
        get(move || async move {
            if hold.swap(false, Ordering::SeqCst) {
                reached.notify_one();
                go.notified().await;
            }
            ics(&[("g1", PAST, "Old show")])
        })
    };
    let new = {
        let read_new = read_new.clone();
        get(move || async move {
            read_new.fetch_add(1, Ordering::SeqCst);
            ics(&[("g1", PAST, "Old show")])
        })
    };
    let server =
        calendars_on(|app| app.route("/pub/old.ics", old).route("/pub/new.ics", new)).await;
    let (state, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/old.ics")).await;
    let id = acc["id"].as_str().unwrap().to_string();
    let settings = json!({ "calendar": "link", "name": "Gigs" });
    link(&c, "t1", &acc, settings).await;

    hold.store(true, Ordering::SeqCst);
    let live = Generic::<Calendar>::new();
    let limit = Duration::from_secs(20);
    let change = async {
        reached.notified().await;
        let body = json!({ "url": server.url("cal.example.org", "/pub/new.ics") });
        let (status, v) = patch(&c, &format!("{ACCOUNTS}/{id}"), body).await;
        assert_eq!(status, StatusCode::OK, "{v}");
        // Read once so far, to check it.
        assert_eq!(read_new.load(Ordering::SeqCst), 1);
        go.notify_one();
    };
    tokio::time::timeout(limit, async { tokio::join!(round(&state, &live), change) })
        .await
        .expect("the round ends");
    let read = async {
        while read_new.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(limit, read)
        .await
        .expect("read again with the new address");
}

#[tokio::test]
async fn asking_for_readings_is_rate_limited() {
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let acc = account(&c, published(&server, "/pub/gigs.ics")).await;
    let uri = format!("{ACCOUNTS}/{}/sync", acc["id"].as_str().unwrap());
    assert_eq!(post(&c, &uri, json!({})).await.0, StatusCode::ACCEPTED);
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let key = format!("account-sync:{}", me["user"]["id"].as_str().unwrap());
    while state.rate_limit.allows(&key) {
        state.rate_limit.record(&key);
    }
    let (status, _) = post(&c, &uri, json!({})).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
}
