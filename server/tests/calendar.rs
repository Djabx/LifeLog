//! Linked calendars read over HTTPS: a published link and a CalDAV account, from fake servers.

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
        json!({ "source": source, "title_filter": "show" }),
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
        json!({ "tracker_id": "t1", "source": source, "name": "  Gigs  ", "include_past": true }),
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
async fn link_errors() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    for (path, why) in [
        ("/pub/page", "pas un calendrier"),
        ("/pub/gone", "introuvable"),
        ("/pub/oops", "502"),
        ("/missing", "accès refusé"),
    ] {
        let source = json!({ "kind": "link", "url": server.url("cal.example.org", path) });
        let (s, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{path}");
        assert!(v["error"].as_str().unwrap().contains(why), "{path}: {v}");
    }
    // Nothing listens there.
    let source = json!({ "kind": "link", "url": "https://cal.example.org:1/x.ics" });
    let (s, v) = post(&c, "/api/v1/calendars/preview", json!({ "source": source })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("injoignable"), "{v}");
}

#[tokio::test]
async fn caldav_account() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    let base = server.url("dav.example.org", "/");
    let account =
        |user: &str, pw: &str| json!({ "server": base, "username": user, "password": pw });

    for user in ["alex", "wk"] {
        let (s, v) = post(&c, "/api/v1/calendars/account", account(user, "app-pw")).await;
        assert_eq!(s, StatusCode::OK, "{user}: {v}");
        let names: Vec<_> = v["calendars"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["shared-home", "Work"], "{user}");
        assert_eq!(v["calendars"][1]["color"], "#FF0000");
    }

    let (s, v) = post(&c, "/api/v1/calendars/account", account("alex", "wrong")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("accès refusé"), "{v}");
    let (s, _) = post(
        &c,
        "/api/v1/calendars/account",
        json!({ "server": "https://localhost/", "username": "a", "password": "b" }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let source = json!({ "kind": "caldav", "server": base, "username": "alex", "password": "app-pw", "calendar": server.url("dav.example.org", "/cal/work/"), "name": "Work" });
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
        json!({ "tracker_id": "t1", "source": source, "name": "Work", "include_past": false }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["calendar"]["kind"], "caldav");
    assert_eq!(v["calendar"]["hint"], "alex · dav.example.org");
    assert_eq!(notes(&c).await, ["Review · Arena"]);

    // A calendar that is gone: the error is kept on the feed.
    let gone = json!({ "kind": "caldav", "server": base, "username": "alex", "password": "app-pw", "calendar": server.url("dav.example.org", "/cal/nope/") });
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": gone }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    assert!(
        v["calendar"]["last_error"]
            .as_str()
            .unwrap()
            .contains("introuvable"),
        "{v}"
    );
    assert_eq!(v["calendar"]["name"], "Calendrier");

    // Refused before storing: a local server.
    let local = json!({ "kind": "caldav", "server": "https://10.0.0.2/", "username": "a", "password": "b", "calendar": server.url("dav.example.org", "/cal/work/") });
    let (s, _) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": local }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn caldav_without_calendars() {
    let server = calendars().await;
    let (_, c) = signed_in(&server).await;
    // A server that answers but knows no principal.
    let (s, v) = post(&c, "/api/v1/calendars/account", json!({ "server": server.url("dav.example.org", "/broken/"), "username": "alex", "password": "app-pw" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
}

#[tokio::test]
async fn calendar_routes_need_a_session() {
    let server = calendars().await;
    let (state, _) = signed_in(&server).await;
    let mut c = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", "/api/v1/calendars"),
        ("POST", "/api/v1/calendars/account"),
        ("POST", "/api/v1/calendars/preview"),
    ] {
        let body = (m == "POST").then(|| json!({ "server": "", "username": "", "password": "", "source": { "kind": "link", "url": "" } }));
        assert_eq!(
            c.send(m, uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{uri}"
        );
    }
}
