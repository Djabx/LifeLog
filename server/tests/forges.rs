//! Forge accounts read over HTTPS: a Forgejo, a GitLab and a GitHub (Enterprise), all fake.

mod common;

use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use common::https::Server;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;

const MIRRORED: &str = "aaaa000000000000000000000000000000000001";

fn header(req: &Request, name: &str) -> String {
    req.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

fn query(req: &Request, key: &str) -> Option<String> {
    url::form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes())
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

fn gh_commit(sha: &str, email: &str, date: &str, message: &str) -> Value {
    json!({
        "sha": sha,
        "html_url": format!("https://example.org/c/{sha}"),
        "commit": { "message": message, "author": { "email": email, "date": date } },
    })
}

/// Pages after the first are empty; `since` drops older commits, like the real APIs.
fn page(req: &Request, items: Vec<Value>, date: impl Fn(&Value) -> &str) -> Response {
    if query(req, "page").as_deref() != Some("1") {
        return Json(json!([])).into_response();
    }
    let since = query(req, "since");
    let items: Vec<Value> = items
        .into_iter()
        .filter(|c| since.as_deref().is_none_or(|s| date(c) >= s))
        .collect();
    Json(items).into_response()
}

async fn forgejo(req: Request) -> Response {
    if header(&req, "authorization") != "token fj-token" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match req.uri().path() {
        "/api/v1/user" => {
            Json(json!({ "login": "alex", "email": "Alex@Example.org" })).into_response()
        }
        "/api/v1/user/emails" => Json(json!([{ "email": "alex@work.example" }])).into_response(),
        "/api/v1/user/repos" => page(
            &req,
            vec![
                json!({ "full_name": "alex/app", "default_branch": "main", "updated_at": "2026-11-30T10:00:00+01:00" }),
                json!({ "full_name": "alex/empty", "default_branch": "main", "empty": true }),
                json!({ "full_name": "alex/new" }),
            ],
            |_| "",
        ),
        "/api/v1/repos/alex/app/commits" => {
            assert_eq!(query(&req, "sha").as_deref(), Some("main"));
            page(
                &req,
                vec![
                    gh_commit(
                        MIRRORED,
                        "alex@example.org",
                        "2026-11-30T09:00:00+01:00",
                        "feat: one\n\nbody",
                    ),
                    gh_commit(
                        "bbbb02",
                        "alex@work.example",
                        "2026-11-29T22:30:00+01:00",
                        "fix: two",
                    ),
                    gh_commit(
                        "cccc03",
                        "someone@else.org",
                        "2026-11-29T20:00:00+01:00",
                        "docs: not mine",
                    ),
                ],
                |c| c["commit"]["author"]["date"].as_str().unwrap(),
            )
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn gitlab(req: Request) -> Response {
    if header(&req, "private-token") != "gl-token" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match req.uri().path() {
        "/api/v4/user" => Json(json!({ "username": "alex", "email": "alex@example.org", "commit_email": "alex@example.org" })).into_response(),
        "/api/v4/user/emails" => StatusCode::FORBIDDEN.into_response(),
        "/api/v4/projects" => page(
            &req,
            vec![
                json!({ "id": 5, "path_with_namespace": "alex/lab", "default_branch": "trunk", "last_activity_at": "2026-11-30T08:00:00Z" }),
                json!({ "id": 6, "path_with_namespace": "alex/void", "default_branch": null }),
            ],
            |_| "",
        ),
        "/api/v4/projects/5/repository/commits" => {
            assert_eq!(query(&req, "ref_name").as_deref(), Some("trunk"));
            page(
                &req,
                vec![json!({
                    "id": "DDDD04", "title": "chore: lab", "message": "chore: lab\n",
                    "author_email": "alex@example.org", "authored_date": "2026-11-28T12:00:00.000+02:00",
                    "web_url": "https://lab.example.org/alex/lab/-/commit/dddd04",
                })],
                |c| c["authored_date"].as_str().unwrap(),
            )
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn github(req: Request) -> Response {
    let auth = header(&req, "authorization");
    if auth == "Bearer gh-limited" && req.uri().path().ends_with("/commits") {
        return (
            StatusCode::FORBIDDEN,
            [("x-ratelimit-remaining", "0")],
            "slow down",
        )
            .into_response();
    }
    if auth != "Bearer gh-token" && auth != "Bearer gh-limited" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match req.uri().path() {
        "/api/v3/user" => Json(json!({ "login": "alex", "id": 7, "email": null })).into_response(),
        "/api/v3/user/repos" => page(
            &req,
            vec![
                json!({ "full_name": "alex/app", "default_branch": "main", "pushed_at": "2026-11-30T09:00:00Z" }),
                json!({ "full_name": "alex/old", "default_branch": "main", "pushed_at": "2020-01-01T00:00:00Z" }),
            ],
            |_| "",
        ),
        "/api/v3/repos/alex/app/commits" => page(
            &req,
            vec![
                // The same commit as on the Forgejo (a mirror), and one made on the website.
                gh_commit(
                    MIRRORED,
                    "alex@example.org",
                    "2026-11-30T08:00:00Z",
                    "feat: one",
                ),
                gh_commit(
                    "eeee05",
                    "7+alex@users.noreply.github.com",
                    "2026-11-30T07:00:00Z",
                    "Update README.md",
                ),
            ],
            |c| c["commit"]["author"]["date"].as_str().unwrap(),
        ),
        "/api/v3/repos/alex/old/commits" => {
            panic!("a repository untouched since the history start is not read")
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn forges() -> Server {
    let app = Router::new().fallback(any(|req: Request| async move {
        match header(&req, "host").split(':').next().unwrap_or("") {
            "git.example.org" => forgejo(req).await,
            "lab.example.org" => gitlab(req).await,
            "ghe.example.org" => github(req).await,
            _ => StatusCode::NOT_FOUND.into_response(),
        }
    }));
    Server::start(app).await
}

async fn signed_in(server: &Server) -> (lifelog_server::AppState, Client) {
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let push = json!({ "changes": { "tracker": [
        tracker("t1", "Commits", "1795600000000-0000-dev1"),
        tracker("t2", "Other", "1795600000000-0000-dev1"),
    ] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (state, c)
}

async fn post(c: &Client, uri: &str, body: Value) -> (StatusCode, Value) {
    let (s, v, _) = c.req("POST", uri, Some(body), None).await;
    (s, v)
}

/// Waits for the background reading of an account to end, and returns the account.
async fn settled(c: &Client, id: &str) -> Value {
    for _ in 0..200 {
        let (_, v, _) = c.req("GET", "/api/v1/forges", None, None).await;
        let a = v["forges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == id)
            .cloned()
            .expect("account listed");
        if a["syncing"] == false && !a["last_sync_at"].is_null() {
            return a;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the account was never read");
}

/// Live entries of a tracker, as the app pulls them: (note, occurred_at, tz_offset).
async fn entries(c: &Client, tracker: &str) -> Vec<(String, String, i64)> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut out: Vec<_> = v["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["deleted_at"].is_null() && e["tracker_id"] == tracker)
        .map(|e| {
            (
                e["note"].as_str().unwrap_or("").to_string(),
                e["occurred_at"].as_str().unwrap().to_string(),
                e["tz_offset"].as_i64().unwrap(),
            )
        })
        .collect();
    out.sort();
    out
}

fn forgejo_body(server: &Server, tracker: &str) -> Value {
    json!({ "tracker_id": tracker, "kind": "forgejo", "url": server.url("git.example.org", "/"), "token": " fj-token " })
}

#[tokio::test]
async fn forgejo_account() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;

    let (s, v) = post(&c, "/api/v1/forges/check", forgejo_body(&server, "t1")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["login"], "alex");
    assert_eq!(
        v["emails"],
        json!(["alex@example.org", "alex@work.example"])
    );
    assert_eq!(v["repos"], 1);
    assert_eq!(v["url"], server.url("git.example.org", ""));

    let (s, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t1")).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["forge"]["syncing"], true);
    assert!(
        v["forge"].get("secret").is_none(),
        "the token stays on the server"
    );
    let id = v["forge"]["id"].as_str().unwrap().to_string();
    let a = settled(&c, &id).await;
    assert!(a["last_error"].is_null(), "{a}");
    assert_eq!(a["stats"], json!({ "repos": 1, "mine": 2, "added": 2 }));
    assert_eq!(
        entries(&c, "t1").await,
        vec![
            (
                "alex/app : feat: one".into(),
                "2026-11-30T08:00:00.000Z".into(),
                60
            ),
            (
                "alex/app : fix: two".into(),
                "2026-11-29T21:30:00.000Z".into(),
                60
            ),
        ]
    );

    // Read again: nothing new.
    let (s, _) = post(&c, &format!("/api/v1/forges/{id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = settled(&c, &id).await;
    assert_eq!(a["stats"]["added"], 0);

    // Fewer addresses: nothing is removed, and the account keeps them.
    let (s, v, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/forges/{id}"),
            Some(json!({ "emails": [" ALEX@example.org", "x"] })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["forge"]["emails"], json!(["alex@example.org"]));
    settled(&c, &id).await;
    assert_eq!(entries(&c, "t1").await.len(), 2);
    let (s, _, _) = c
        .req(
            "PATCH",
            &format!("/api/v1/forges/{id}"),
            Some(json!({ "emails": ["nope"] })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _, _) = c
        .req(
            "PATCH",
            "/api/v1/forges/nope",
            Some(json!({ "emails": ["a@b.c"] })),
            None,
        )
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Unlinked: the entries stay.
    let (s, _, _) = c
        .req("DELETE", &format!("/api/v1/forges/{id}"), None, None)
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _, _) = c
        .req("DELETE", &format!("/api/v1/forges/{id}"), None, None)
        .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = post(&c, &format!("/api/v1/forges/{id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(entries(&c, "t1").await.len(), 2);
}

#[tokio::test]
async fn several_forges_count_a_commit_once() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let (_, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t1")).await;
    settled(&c, v["forge"]["id"].as_str().unwrap()).await;

    // GitHub keeps the address private: only its own ones are known.
    let gh = json!({ "kind": "github", "url": "ghe.example.org", "token": "gh-token" });
    let (_, v) = post(&c, "/api/v1/forges/check", gh).await;
    assert_eq!(
        v["emails"],
        json!([
            "7+alex@users.noreply.github.com",
            "alex@users.noreply.github.com"
        ])
    );

    // GitHub Enterprise, from a date: the old repository is not read.
    let (s, v) = post(
        &c,
        "/api/v1/forges",
        json!({ "tracker_id": "t1", "kind": "github", "url": "ghe.example.org", "token": "gh-token", "since": "2026-11-01T00:00:00+01:00", "emails": ["alex@example.org", "7+alex@users.noreply.github.com"] }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["forge"]["since"], "2026-10-31T23:00:00+00:00");
    let a = settled(&c, v["forge"]["id"].as_str().unwrap()).await;
    assert_eq!(
        a["stats"],
        json!({ "repos": 1, "mine": 2, "added": 1 }),
        "{a}"
    );

    // GitLab, with its own repository and dates.
    let (s, v) = post(
        &c,
        "/api/v1/forges",
        json!({ "tracker_id": "t1", "kind": "gitlab", "url": server.url("lab.example.org", ""), "token": "gl-token", "emails": ["alex@example.org"] }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let a = settled(&c, v["forge"]["id"].as_str().unwrap()).await;
    assert_eq!(a["stats"]["added"], 1, "{a}");

    let notes: Vec<String> = entries(&c, "t1").await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        notes,
        vec![
            "alex/app : Update README.md",
            "alex/app : feat: one",
            "alex/app : fix: two",
            "alex/lab : chore: lab",
        ]
    );
    let lab = entries(&c, "t1")
        .await
        .into_iter()
        .find(|e| e.0.contains("lab"))
        .unwrap();
    assert_eq!((lab.1.as_str(), lab.2), ("2026-11-28T10:00:00.000Z", 120));
    // Another tracker counts the same commits separately.
    let (_, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t2")).await;
    settled(&c, v["forge"]["id"].as_str().unwrap()).await;
    assert_eq!(entries(&c, "t2").await.len(), 2);
}

#[tokio::test]
async fn trashed_commits_stay_out() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let (_, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t1")).await;
    let id = v["forge"]["id"].as_str().unwrap().to_string();
    settled(&c, &id).await;
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut ev = v["changes"]["event"][0].clone();
    ev["deleted_at"] = json!("2026-12-01T00:00:00.000Z");
    ev["updated_at"] = json!("1895600000000-0000-dev1");
    c.req(
        "POST",
        "/api/v1/changes",
        Some(json!({ "changes": { "event": [ev] } })),
        None,
    )
    .await;
    // Reading from the start again does not bring it back.
    c.req(
        "PATCH",
        &format!("/api/v1/forges/{id}"),
        Some(json!({ "emails": ["alex@example.org", "alex@work.example"] })),
        None,
    )
    .await;
    let a = settled(&c, &id).await;
    assert_eq!(a["stats"]["added"], 0, "{a}");
    assert_eq!(entries(&c, "t1").await.len(), 1);
}

#[tokio::test]
async fn forge_errors() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let fj = server.url("git.example.org", "");
    for (body, why) in [
        (
            json!({ "kind": "svn", "url": fj, "token": "x" }),
            "forge inconnue",
        ),
        (
            json!({ "kind": "forgejo", "url": fj, "token": "  " }),
            "jeton manquant",
        ),
        (
            json!({ "kind": "forgejo", "url": "", "token": "x" }),
            "adresse de l'instance",
        ),
        (
            json!({ "kind": "forgejo", "url": "http://git.example.org", "token": "x" }),
            "https",
        ),
        (
            json!({ "kind": "forgejo", "url": "10.0.0.1", "token": "x" }),
            "locale",
        ),
        (
            json!({ "kind": "forgejo", "url": fj, "token": "wrong" }),
            "jeton refusé",
        ),
        (
            json!({ "kind": "gitlab", "url": server.url("ghe.example.org", "/nothing"), "token": "x" }),
            "jeton refusé",
        ),
        (
            json!({ "kind": "forgejo", "url": "https://git.example.org:1", "token": "x" }),
            "injoignable",
        ),
    ] {
        let (s, v) = post(&c, "/api/v1/forges/check", body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
        assert!(v["error"].as_str().unwrap().contains(why), "{body}: {v}");
    }
    let mut b = forgejo_body(&server, "nope");
    let (s, v) = post(&c, "/api/v1/forges", b.clone()).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("compteur inconnu"));
    b["tracker_id"] = json!("t1");
    b["since"] = json!("yesterday");
    let (s, v) = post(&c, "/api/v1/forges", b).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("date"));
}

#[tokio::test]
async fn a_failed_reading_is_shown() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let (s, v) = post(
        &c,
        "/api/v1/forges",
        json!({ "tracker_id": "t1", "kind": "github", "url": "ghe.example.org", "token": "gh-limited" }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let a = settled(&c, v["forge"]["id"].as_str().unwrap()).await;
    assert!(a["last_error"].as_str().unwrap().contains("limite"), "{a}");
    assert!(a["stats"].is_null());
    assert!(entries(&c, "t1").await.is_empty());
}

#[tokio::test]
async fn forge_routes_need_a_session() {
    let server = forges().await;
    let (state, _) = signed_in(&server).await;
    let mut c = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", "/api/v1/forges"),
        ("POST", "/api/v1/forges/check"),
        ("POST", "/api/v1/forges"),
        ("POST", "/api/v1/forges/x/sync"),
        ("DELETE", "/api/v1/forges/x"),
    ] {
        let body = (m == "POST")
            .then(|| json!({ "tracker_id": "t1", "kind": "forgejo", "url": "", "token": "" }));
        assert_eq!(
            c.send(m, uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn one_kind_of_external_data_per_tracker() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let (_, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t1")).await;
    settled(&c, v["forge"]["id"].as_str().unwrap()).await;
    let source = json!({ "kind": "link", "url": "https://cal.example.org/pub/gigs.ics" });
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t1", "source": source }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("commits"), "{v}");

    // The other way round: a calendar first, then no forge account.
    let (s, v) = post(
        &c,
        "/api/v1/calendars",
        json!({ "tracker_id": "t2", "source": source }),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let (s, v) = post(&c, "/api/v1/forges", forgejo_body(&server, "t2")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("calendrier"), "{v}");
}
