//! Linked calendars read over HTTPS: a published link and a CalDAV account, from fake servers.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::Router;
use base64::Engine;
use common::https::Server;
use common::*;
use serde_json::{json, Value};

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

/// A CalDAV server: `alex` answers on the root, `wk` only on /.well-known/caldav.
async fn dav(req: Request) -> Response {
    let Some((name, pass)) = user(req.headers()) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if pass != "app-pw" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let principal = format!(
        r#"<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/{name}/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>"#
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
    Server::start(app).await
}

async fn signed_in(server: &Server) -> (lifelog_server::AppState, Client) {
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let push =
        json!({ "changes": { "tracker": [tracker("t1", "Shows", "1795600000000-0000-dev1")] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (state, c)
}

async fn post(c: &Client, uri: &str, body: Value) -> (StatusCode, Value) {
    let (s, v, _) = c.req("POST", uri, Some(body), None).await;
    (s, v)
}

/// Notes of the tracker's events, as the app pulls them.
async fn notes(c: &Client) -> Vec<String> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut out: Vec<String> = v["changes"]["event"]
        .as_array()
        .unwrap()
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
    let link = server
        .url("cal.example.org", "/pub/gigs.ics")
        .replace("https://", "webcal://");
    let source = json!({ "kind": "link", "url": link });

    let (s, v) = post(
        &c,
        "/api/v1/calendars/preview",
        json!({ "source": source, "settings": { "title_filter": "show" } }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (
            v["name"].clone(),
            v["total"].clone(),
            v["upcoming"].clone(),
            v["past"].clone()
        ),
        (json!("Gigs"), json!(2), json!(1), json!(1))
    );
    assert_eq!(v["next"][0]["title"], "Big show");
    assert_eq!(v["last"][0]["location"], "Arena");

    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "name": "  Gigs  ", "settings": { "include_past": true } }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let feed = &v["calendar"];
    assert_eq!(feed["name"], "Gigs");
    assert!(feed["last_error"].is_null(), "{feed}");
    assert_eq!(feed["stats"]["added"], 3);
    assert_eq!(notes(&c).await.len(), 3);

    let id = feed["id"].as_str().unwrap();
    let (s, v) = post(&c, &format!("/api/v1/calendars/{id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["calendar"]["stats"]["added"], 0);
    let (s, _, _) = c
        .req("POST", "/api/v1/calendars/nope/sync", None, None)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _, _) = c.req("DELETE", "/api/v1/calendars/nope", None, None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_calendar_has_a_name_and_an_icon() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "name": "Gigs" }),
    )
    .await;
    let feed = &v["calendar"];
    assert!(feed["icon"].is_null());
    let uri = format!("/api/v1/calendars/{}", feed["id"].as_str().unwrap());

    let (s, v, _) = c
        .req(
            "PATCH",
            &uri,
            Some(json!({ "name": " Concerts ", "icon": "🎸" })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["calendar"]["name"].clone(), v["calendar"]["icon"].clone()),
        (json!("Concerts"), json!("🎸"))
    );
    // No name: kept. No icon: the default again.
    let (_, v, _) = c.req("PATCH", &uri, Some(json!({})), None).await;
    assert_eq!(v["calendar"]["name"], "Concerts");
    assert!(v["calendar"]["icon"].is_null());
    let (s, _, _) = c
        .req("PATCH", "/api/v1/calendars/nope", Some(json!({})), None)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_settings_of_a_linked_calendar_can_be_changed() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source }),
    )
    .await;
    let feed = &v["calendar"];
    assert_eq!(feed["settings"]["include_past"], true);
    assert!(feed["settings"]["title_filter"].is_null());
    let uri = format!(
        "/api/v1/calendars/{}/settings",
        feed["id"].as_str().unwrap()
    );

    let (s, v, _) = c
        .req(
            "PATCH",
            &uri,
            Some(json!({ "include_past": false, "title_filter": " Concert " })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["calendar"]["settings"]["include_past"], false);
    assert_eq!(v["calendar"]["settings"]["title_filter"], "Concert");
    // An empty filter takes everything again; past events are back by default.
    let (_, v, _) = c
        .req("PATCH", &uri, Some(json!({ "title_filter": "  " })), None)
        .await;
    assert_eq!(v["calendar"]["settings"]["include_past"], true);
    assert!(v["calendar"]["settings"]["title_filter"].is_null());
    // Wrong types are refused, and nothing is stored.
    let (s, _, _) = c
        .req("PATCH", &uri, Some(json!({ "include_past": "no" })), None)
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = c
        .req(
            "PATCH",
            "/api/v1/calendars/nope/settings",
            Some(json!({})),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn an_older_app_can_still_send_the_filter_at_the_top_level() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "include_past": false, "title_filter": "show" }),
    )
    .await;
    assert_eq!(v["calendar"]["settings"]["include_past"], false);
    assert_eq!(v["calendar"]["settings"]["title_filter"], "show");
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "settings": [1] }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

#[tokio::test]
async fn a_reimport_rebuilds_what_the_calendar_brought() {
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "name": "Gigs" }),
    )
    .await;
    let feed = v["calendar"]["id"].as_str().unwrap().to_string();
    assert_eq!(notes(&c).await.len(), 3);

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
    gone["source"] = json!(json!({ "feed": feed, "cal": "Gigs", "uid": "gone" }).to_string());
    let mut by_hand = event("by-hand", "t1", "1795600000002-0000-dev1");
    by_hand["note"] = json!("Typed");
    let push = json!({ "changes": { "event": [gone, by_hand] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(notes(&c).await, ["Cancelled show", "Typed"]);

    // A normal reading leaves the trash alone.
    let (_, v) = post(&c, &format!("/api/v1/calendars/{feed}/sync"), json!({})).await;
    assert_eq!(v["calendar"]["stats"]["added"], 0);
    assert_eq!(notes(&c).await, ["Cancelled show", "Typed"]);

    // A reimport brings it back, erases what the calendar lost, and keeps what was typed.
    let (s, v) = post(&c, &format!("/api/v1/calendars/{feed}/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v["calendar"]["last_error"].is_null(), "{v}");
    let n = notes(&c).await;
    assert_eq!(n.len(), 4, "{n:?}");
    assert!(n.contains(&"Typed".to_string()) && !n.contains(&"Cancelled show".to_string()));
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let purged: Vec<_> = v["changes"]["purge"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].clone())
        .collect();
    assert_eq!(purged, [json!("gone")]);

    // Again: nothing to change.
    let (_, v) = post(&c, &format!("/api/v1/calendars/{feed}/reimport"), json!({})).await;
    assert_eq!(notes(&c).await.len(), 4);
    assert_eq!(v["calendar"]["stats"]["added"], 0);
    let (s, _) = post(&c, "/api/v1/calendars/nope/reimport", json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn erased_events_are_remembered_until_a_reimport() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "name": "Gigs" }),
    )
    .await;
    let feed = v["calendar"]["id"].as_str().unwrap().to_string();
    let (_, all, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let big = all["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["note"].as_str().unwrap().starts_with("Big show"))
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // The user erases it for good: the calendar remembers, and says so.
    let purge = json!({ "changes": { "purge": [{ "id": big, "tbl": "event", "updated_at": "1795600000001-0000-dev1", "device_id": "dev1" }] } });
    c.req("POST", "/api/v1/changes", Some(purge), None).await;
    let (_, v) = post(&c, &format!("/api/v1/calendars/{feed}/sync"), json!({})).await;
    assert_eq!(v["calendar"]["stats"]["erased"], 1, "{v}");
    assert_eq!(v["calendar"]["stats"]["added"], 0);
    assert_eq!(notes(&c).await.len(), 2);

    // A reimport forgets it: back once, under another id.
    let (_, v) = post(&c, &format!("/api/v1/calendars/{feed}/reimport"), json!({})).await;
    assert_eq!(v["calendar"]["stats"]["erased"], 0, "{v}");
    assert_eq!(notes(&c).await.len(), 3);
    let (_, all, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    assert!(all["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["id"] != big.as_str()));
    let (_, v) = post(&c, &format!("/api/v1/calendars/{feed}/sync"), json!({})).await;
    assert_eq!(
        (
            v["calendar"]["stats"]["added"].clone(),
            v["calendar"]["stats"]["erased"].clone()
        ),
        (json!(0), json!(0))
    );
    assert_eq!(notes(&c).await.len(), 3);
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
        let source = json!({ "kind": "link", "url": server.url("cal.example.org", path) });
        let (s, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{path}");
        assert!(v["error"].as_str().unwrap().contains(why), "{path}: {v}");
        assert_eq!(v["code"], code, "{path}: {v}");
        if code == "calendar.status" {
            assert_eq!(v["args"]["status"], 502, "{v}");
        }
    }
    // A plain `http://` address is refused with its own code.
    let source = json!({ "kind": "link", "url": "http://cal.example.org/x.ics" });
    let (_, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
    assert_eq!(v["code"], "calendar.bad_scheme", "{v}");
    // Nothing listens there.
    let source = json!({ "kind": "link", "url": "https://cal.example.org:1/x.ics" });
    let (s, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("injoignable"), "{v}");
    // The app builds its sentence from the step and the reason.
    assert_eq!(
        (
            v["code"].as_str(),
            v["args"]["step"].as_str(),
            v["args"]["why"].as_str()
        ),
        (Some("calendar.network"), Some("fetch"), Some("connect")),
        "{v}"
    );
}

#[tokio::test]
async fn caldav_account() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let base = server.url("dav.example.org", "/");
    let account =
        |user: &str, pw: &str| json!({ "server": base, "username": user, "password": pw });

    let mut ids = vec![];
    for user in ["alex", "wk", "alex"] {
        let (s, v) = post(&c, "/api/v1/caldav-accounts", account(user, "app-pw")).await;
        assert_eq!(s, StatusCode::CREATED, "{user}: {v}");
        let names: Vec<_> = v["calendars"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["shared-home", "Work"], "{user}");
        assert_eq!(v["calendars"][1]["color"], "#FF0000");
        assert!(v["account"]["password"].is_null() && v["account"]["secret"].is_null());
        ids.push(v["account"]["id"].as_str().unwrap().to_string());
    }
    // The same account again is the same one.
    assert_eq!(ids[0], ids[2]);
    let (_, v, _) = c.req("GET", "/api/v1/caldav-accounts", None, None).await;
    assert_eq!(v["accounts"].as_array().unwrap().len(), 2);
    assert_eq!(v["accounts"][0]["hint"], "alex · dav.example.org");
    let alex = ids[0].clone();

    let (s, v) = post(&c, "/api/v1/caldav-accounts", account("alex", "wrong")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("accès refusé"), "{v}");
    let (s, _) = post(
        &c,
        "/api/v1/caldav-accounts",
        json!({ "server": "https://localhost/", "username": "a", "password": "b" }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Its calendars, read again with the kept password.
    let (s, v, _) = c
        .req(
            "GET",
            &format!("/api/v1/caldav-accounts/{alex}/calendars"),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["calendars"].as_array().unwrap().len(), 2);
    let (s, _, _) = c
        .req("GET", "/api/v1/caldav-accounts/nope/calendars", None, None)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    let source = json!({ "kind": "account", "account": alex, "calendar": server.url("dav.example.org", "/cal/work/"), "name": "Work" });
    let (s, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["total"].clone(), v["upcoming"].clone()),
        (json!(2), json!(1))
    );

    // Past events left out: only the future one comes.
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "name": "Work", "settings": { "include_past": false } }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["calendar"]["kind"], "caldav");
    assert_eq!(v["calendar"]["hint"], "alex · dav.example.org");
    assert_eq!(v["calendar"]["account_id"], alex.as_str());
    assert_eq!(notes(&c).await, ["Review · Arena"]);

    // A password given with the calendar makes an account of it.
    let gone = json!({ "kind": "caldav", "server": base, "username": "alex", "password": "app-pw", "calendar": server.url("dav.example.org", "/cal/nope/") });
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": gone }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    // A calendar that is gone: the error is kept on the feed.
    assert!(
        v["calendar"]["last_error"]
            .as_str()
            .unwrap()
            .contains("introuvable"),
        "{v}"
    );
    assert_eq!(v["calendar"]["name"], "Calendrier");
    assert_eq!(v["calendar"]["account_id"], alex.as_str());

    // Refused before storing: a local server, an unknown account.
    let local = json!({ "kind": "caldav", "server": "https://10.0.0.2/", "username": "a", "password": "b", "calendar": server.url("dav.example.org", "/cal/work/") });
    let unknown = json!({ "kind": "account", "account": "nope", "calendar": server.url("dav.example.org", "/cal/work/") });
    for source in [local, unknown] {
        let (s, _) = post(
            &c,
            "/api/v1/calendars",
            json!({ "tracker_id": "t1", "source": source }),
        )
        .await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
    }

    // Removing the account unlinks its calendars, and keeps their events.
    let (s, _, _) = c
        .req(
            "DELETE",
            &format!("/api/v1/caldav-accounts/{alex}"),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let (_, v, _) = c.req("GET", "/api/v1/calendars", None, None).await;
    assert_eq!(v["calendars"], json!([]));
    assert_eq!(notes(&c).await, ["Review · Arena"]);
    let (s, _, _) = c
        .req(
            "DELETE",
            &format!("/api/v1/caldav-accounts/{alex}"),
            None,
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

/// Calendars linked before accounts existed get theirs, and keep being read.
#[tokio::test]
async fn caldav_feeds_get_an_account() {
    use lifelog_server::calendar::{accounts, NewFeed, Source};
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    let source = Source::Caldav {
        server: server.url("dav.example.org", "/"),
        username: "alex".into(),
        password: "app-pw".into(),
        calendar: server.url("dav.example.org", "/cal/work/"),
        name: Some("Work".into()),
    };
    let sealed = state.seal_source(&source).unwrap();
    for name in ["Work", "Work again"] {
        state
            .db
            .insert_feed(
                uid,
                &sealed,
                &NewFeed {
                    tracker_id: "t1",
                    source: &source,
                    hint: &source.hint(),
                    name,
                    settings: &serde_json::Map::new(),
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(accounts::adopt(&state).await.unwrap(), 2);
    // Done once.
    assert_eq!(accounts::adopt(&state).await.unwrap(), 0);

    let (_, v, _) = c.req("GET", "/api/v1/caldav-accounts", None, None).await;
    let list = v["accounts"].as_array().unwrap();
    assert_eq!(list.len(), 1, "{v}");
    let (_, v, _) = c.req("GET", "/api/v1/calendars", None, None).await;
    let feeds = v["calendars"].as_array().unwrap();
    assert!(
        feeds.iter().all(|f| f["account_id"] == list[0]["id"]),
        "{v}"
    );
    assert_eq!(feeds[0]["hint"], "alex · dav.example.org");

    let id = feeds[0]["id"].as_str().unwrap();
    let (s, v) = post(&c, &format!("/api/v1/calendars/{id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::OK);
    assert!(v["calendar"]["last_error"].is_null(), "{v}");
    assert_eq!(v["calendar"]["stats"]["added"], 2);
}

#[tokio::test]
async fn caldav_without_calendars() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    // A server that answers but knows no principal.
    let (s, v) = post(&c, "/api/v1/caldav-accounts", json!({ "server": server.url("dav.example.org", "/broken/"), "username": "alex", "password": "app-pw" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

#[tokio::test]
async fn calendar_routes_need_a_session() {
    let server = calendars().await;
    let (state, _) = signed_in(&server).await;
    let mut c = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", "/api/v1/calendars"),
        ("GET", "/api/v1/caldav-accounts"),
        ("POST", "/api/v1/caldav-accounts"),
        ("GET", "/api/v1/caldav-accounts/x/calendars"),
        ("DELETE", "/api/v1/caldav-accounts/x"),
        ("POST", "/api/v1/calendars/preview"),
        ("PATCH", "/api/v1/calendars/x"),
        ("PATCH", "/api/v1/calendars/x/settings"),
        ("POST", "/api/v1/calendars/x/reimport"),
    ] {
        let body = (m == "POST" || m == "PATCH").then(|| json!({ "server": "", "username": "", "password": "", "source": { "kind": "link", "url": "" } }));
        assert_eq!(
            c.send(m, uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn the_engine_reads_linked_calendars_one_at_a_time() {
    use lifelog_server::calendar::{sync, Connector};
    use lifelog_server::connector::{round, Live};
    let server = calendars().await;
    let (state, c) = signed_in(&server).await;
    let source = json!({ "kind": "link", "url": server.url("cal.example.org", "/pub/gigs.ics") });
    let (_, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source, "settings": { "include_past": true } }),
    )
    .await;
    let id = v["calendar"]["id"].as_str().unwrap().to_string();
    assert_eq!(Connector.accounts(&state).await.unwrap(), vec![id.clone()]);
    // A round reads it again: nothing new, nothing shown as failing.
    round(&state, &Connector).await;
    assert!(!state.engine.running("calendar", &id));
    // While a reading runs, another one waits its turn and the loop skips it quietly.
    let feed = state.db.feed_by_id(&id).await.unwrap().unwrap();
    let guard = state.engine.guard("calendar", &id).unwrap();
    let busy = sync(&state, &feed).await.unwrap_err();
    assert_eq!(
        busy.downcast_ref::<lifelog_server::error::Coded>()
            .unwrap()
            .code,
        "connector.busy"
    );
    Connector.sync(&state, &id).await.unwrap();
    drop(guard);
    assert!(sync(&state, &feed).await.is_ok());
    assert!(state.db.feed_by_id("nope").await.unwrap().is_none());
    Connector.sync(&state, "nope").await.unwrap();
    // Removing the calendar ends the wait of a failing one.
    state.engine.record("calendar", &id, false);
    state.engine.record("calendar", &id, false);
    assert!(!state.engine.due("calendar", &id));
    let (s, _, _) = c
        .req("DELETE", &format!("/api/v1/calendars/{id}"), None, None)
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(state.engine.due("calendar", &id));
}
