//! Forge accounts read over HTTPS, through the generic accounts of `accounts.rs`: a Forgejo, a
//! GitLab and a GitHub (Enterprise), all fake.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use common::contract::{self, Live, More, Subject};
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

async fn forgejo_api(req: Request) -> Response {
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
    let token = header(&req, "private-token");
    if token != "gl-token" && token != "gl-rule" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if token == "gl-rule" && req.uri().path().ends_with("/commits") {
        GL_SINCE
            .lock()
            .unwrap()
            .push(query(&req, "since").unwrap_or_default());
    }
    match req.uri().path() {
        "/api/v4/user" => Json(json!({ "username": "alex", "name": "Alex Dupont", "email": "alex@example.org", "commit_email": "alex@example.org" })).into_response(),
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
                vec![
                    json!({
                        "id": "DDDD04", "title": "chore: lab", "message": "chore: lab\n",
                        "author_name": "Alex Dupont", "author_email": "alex@example.org",
                        "authored_date": "2026-11-28T12:00:00.000+02:00",
                        "web_url": "https://lab.example.org/alex/lab/-/commit/dddd04",
                    }),
                    // Made with another address under the same name: not counted, but noticed.
                    json!({
                        "id": "EEEE0A", "title": "fix: lab", "message": "fix: lab\n",
                        "author_name": "Alex Dupont", "author_email": "alex@laptop.lan",
                        "authored_date": "2026-11-27T12:00:00.000+02:00",
                        "web_url": "https://lab.example.org/alex/lab/-/commit/eeee0a",
                    }),
                    json!({
                        "id": "FFFF0B", "title": "feat: other", "message": "feat: other\n",
                        "author_name": "Someone Else", "author_email": "bob@example.org",
                        "authored_date": "2026-11-27T13:00:00.000+02:00",
                        "web_url": "https://lab.example.org/alex/lab/-/commit/ffff0b",
                    }),
                ],
                |c| c["authored_date"].as_str().unwrap(),
            )
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The `since` of every GitLab commit list asked with the token `gl-rule` (empty: none).
static GL_SINCE: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The searches GitHub received: (authorization, query).
static SEARCHES: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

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
    if ![
        "Bearer gh-token",
        "Bearer gh-limited",
        "Bearer gh-search",
        "Bearer gh-history",
        "Bearer gh-nosearch",
    ]
    .contains(&auth.as_str())
    {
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
        // Commits to a project the account is not a member of: only the search sees them.
        "/api/v3/search/commits" if auth == "Bearer gh-search" || auth == "Bearer gh-history" => {
            let q = query(&req, "q").unwrap();
            assert!(q.starts_with("author:alex "));
            SEARCHES.lock().unwrap().push((auth.clone(), q));
            let mut other = gh_commit(
                "bbbb77",
                "alex@laptop.lan",
                "2026-11-20T10:00:00Z",
                "nixos/foo: fix build",
            );
            other["author"] = json!({ "login": "alex" });
            other["repository"] = json!({ "full_name": "NixOS/nixpkgs" });
            // The same commit twice (windows overlap), one already read through the repository, one of someone else.
            let mut same = gh_commit(
                MIRRORED,
                "alex@example.org",
                "2026-11-30T08:00:00Z",
                "feat: one",
            );
            same["author"] = json!({ "login": "alex" });
            same["repository"] = json!({ "full_name": "alex/app" });
            let mut theirs =
                gh_commit("cccc88", "bob@example.org", "2026-11-21T10:00:00Z", "other");
            theirs["author"] = json!({ "login": "bob" });
            theirs["repository"] = json!({ "full_name": "NixOS/nixpkgs" });
            Json(json!({ "total_count": 4, "items": [other.clone(), other, same, theirs] }))
                .into_response()
        }
        // A token the search refuses: the reading still works.
        "/api/v3/search/commits" if auth == "Bearer gh-nosearch" => {
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        "/api/v3/repos/alex/old/commits" => {
            panic!("a repository untouched since the history start is not read")
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn too_many() -> Response {
    (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "0")]).into_response()
}

async fn forges() -> Server {
    forges_on(|app| app).await
}

/// The same, changed by `wrap`.
async fn forges_on(wrap: impl FnOnce(Router) -> Router) -> Server {
    // `slow` asks to wait once, then answers; `limited` never stops asking.
    let waited = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let app = Router::new().fallback(any(move |req: Request| {
        let waited = waited.clone();
        async move {
            match header(&req, "host").split(':').next().unwrap_or("") {
                "slow.example.org" if !waited.swap(true, std::sync::atomic::Ordering::SeqCst) => {
                    too_many()
                }
                "slow.example.org" => forgejo_api(req).await,
                "limited.example.org" => too_many(),
                "git.example.org" => forgejo_api(req).await,
                "lab.example.org" => gitlab(req).await,
                "ghe.example.org" => github(req).await,
                _ => StatusCode::NOT_FOUND.into_response(),
            }
        }
    }));
    Server::start(wrap(app)).await
}

/// Gives the only link of an account this state.
async fn set_state(state: &lifelog_server::AppState, account: &str, to: &Value) {
    let links = state.db.connector_links_of(account).await.unwrap();
    let saved = state.db.save_connector_link_state(&links[0], to).await;
    assert!(saved.unwrap());
}

async fn signed_in(server: &Server) -> (lifelog_server::AppState, Client) {
    let state = state_with_http(|_| {}, server.http.clone()).await;
    let c = login(&state).await;
    let push = json!({ "changes": { "tile": [
        tile("t1", "Commits", "1795600000000-0000-dev1"),
        tile("t2", "Other", "1795600000000-0000-dev1"),
    ] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    (state, c)
}

const ACCOUNTS: &str = "/api/v1/connectors/forge/accounts";
const LINKS: &str = "/api/v1/connectors/forge/links";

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

/// Live events of a tile, as the app pulls them: (note, occurred_at, tz_offset).
async fn entries(c: &Client, tile: &str) -> Vec<(String, String, i64)> {
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let mut out: Vec<_> = v["changes"]["event"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["deleted_at"].is_null() && e["tile_id"] == tile)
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

fn forgejo(server: &Server) -> Value {
    json!({ "kind": "forgejo", "instance": server.url("git.example.org", "/"), "token": " fj-token " })
}

/// Adds an account in the general settings, and returns it once its first reading ended.
async fn account(c: &Client, body: Value) -> Value {
    let (s, v) = post(c, ACCOUNTS, body).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    settled(c, v["account"]["id"].as_str().unwrap(), 0).await
}

/// Links an account to a tile with these settings; returns the account once every link was read,
/// with the new link under `link`.
async fn link(c: &Client, tile: &str, account: &Value, settings: Value) -> Value {
    let id = account["id"].as_str().unwrap();
    let (_, list, _) = c.req("GET", ACCOUNTS, None, None).await;
    let n = list["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == id)
        .map_or(0, |a| a["links"].as_array().unwrap().len());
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

/// A forge that answers 429 (GitLab sends no `x-ratelimit-*` header) is waited for, then asked
/// again; one that keeps refusing gives a clear error.
#[tokio::test]
async fn too_many_requests_are_retried_then_reported() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let body = |host: &str| json!({ "kind": "forgejo", "instance": server.url(host, "/"), "token": "fj-token" });
    let acc = account(&c, body("slow.example.org")).await;
    assert_eq!(acc["settings"]["login"], "alex");
    let (s, v) = post(&c, ACCOUNTS, body("limited.example.org")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert!(
        v["error"].as_str().unwrap().contains("request limit"),
        "{v}"
    );
}

#[tokio::test]
async fn forgejo_account() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;

    let acc = account(&c, forgejo(&server)).await;
    assert_eq!(acc["name"], "Forgejo · alex");
    assert_eq!(acc["settings"]["login"], "alex");
    assert_eq!(acc["settings"]["kind"], "forgejo");
    assert_eq!(
        acc["settings"]["emails"],
        json!(["alex@example.org", "alex@work.example"])
    );
    assert_eq!(
        acc["settings"]["instance"],
        server.url("git.example.org", "")
    );
    assert_eq!(acc["stored"], json!(["token"]));
    assert!(acc.get("secret").is_none(), "the token stays on the server");

    let a = link(&c, "t1", &acc, json!({})).await;
    assert!(a["last_error"].is_null(), "{a}");
    assert_eq!(
        a["stats"],
        json!({ "links": 1, "repos": 1, "mine": 2, "added": 2, "erased": 0, "total": 2 })
    );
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
    let (id, acc_id) = (lid(&a), acc["id"].as_str().unwrap().to_string());

    // Read again: nothing new.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["added"], 0);

    // Fewer addresses: nothing is removed, and the link keeps them.
    let uri = format!("{LINKS}/{id}/settings");
    let (s, v) = patch(&c, &uri, json!({ "emails": " ALEX@example.org, x" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["link"]["settings"]["emails"], "ALEX@example.org, x");
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["mine"], 1);
    assert_eq!(entries(&c, "t1").await.len(), 2);
    let (s, v) = patch(&c, &uri, json!({ "emails": "nope" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "forge.emails_missing");
    let (s, _) = patch(
        &c,
        &format!("{LINKS}/nope/settings"),
        json!({ "emails": "a@b.c" }),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // Unlinked: the events stay, and so does the account.
    assert_eq!(delete(&c, &format!("{LINKS}/{id}")).await.0, StatusCode::OK);
    assert_eq!(
        delete(&c, &format!("{LINKS}/{id}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(entries(&c, "t1").await.len(), 2);

    // Removing the account unlinks every tile it feeds.
    let a = link(&c, "t1", &acc, json!({})).await;
    link(&c, "t2", &a, json!({})).await;
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{acc_id}")).await.0,
        StatusCode::OK
    );
    let (_, v, _) = c.req("GET", LINKS, None, None).await;
    assert_eq!(v["links"], json!([]));
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{acc_id}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(entries(&c, "t2").await.len(), 2);
}

#[tokio::test]
async fn removing_can_trash_what_came_from_it() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    let a = link(&c, "t1", &fj, json!({})).await;
    let id = lid(&a);
    link(&c, "t2", &a, json!({})).await;
    assert_eq!(entries(&c, "t1").await.len(), 2);
    assert_eq!(entries(&c, "t2").await.len(), 2);

    // Every event says which account it came from.
    let (_, v, _) = c.req("GET", "/api/v1/changes?since=0", None, None).await;
    let src: Value =
        serde_json::from_str(v["changes"]["event"][0]["source"].as_str().unwrap()).unwrap();
    assert_eq!(src["forge"], fj["id"]);
    assert_eq!(src["kind"], "forgejo");
    assert!(src["host"].as_str().unwrap().starts_with("git.example.org"));
    assert!(src["login"].is_string());

    // Unlinking a tile trashes its events only.
    let (s, v) = delete(&c, &format!("{LINKS}/{id}?entries=trash")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["trashed"], 2);
    assert_eq!(entries(&c, "t1").await.len(), 0);
    assert_eq!(entries(&c, "t2").await.len(), 2);

    // Removing the account trashes the rest.
    let acc_id = fj["id"].as_str().unwrap();
    let (s, v) = delete(&c, &format!("{ACCOUNTS}/{acc_id}?entries=trash")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["trashed"], 2);
    assert_eq!(entries(&c, "t2").await.len(), 0);
}

#[tokio::test]
async fn several_forges_count_a_commit_once() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    link(&c, "t1", &fj, json!({})).await;

    // GitHub keeps the address private: only its own ones are known.
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-token" }),
    )
    .await;
    assert_eq!(
        gh["settings"]["emails"],
        json!([
            "7+alex@users.noreply.github.com",
            "alex@users.noreply.github.com"
        ])
    );

    // GitHub Enterprise, from a date: the old repository is not read.
    let a = link(
        &c,
        "t1",
        &gh,
        json!({ "since": "2026-11-01T00:00:00+01:00", "emails": "alex@example.org, 7+alex@users.noreply.github.com" }),
    )
    .await;
    assert_eq!(
        a["stats"],
        json!({ "links": 1, "repos": 1, "mine": 2, "added": 1, "erased": 0, "total": 3 }),
        "{a}"
    );

    // GitLab, with its own repository and dates.
    let gl = account(
        &c,
        json!({ "kind": "gitlab", "instance": server.url("lab.example.org", ""), "token": "gl-token" }),
    )
    .await;
    let a = link(&c, "t1", &gl, json!({})).await;
    assert_eq!(a["stats"]["added"], 2, "{a}");
    // A commit under the account's name with an address that is not known counts too (the name is
    // the same whatever the identity); someone else's does not. Typed addresses: only them.
    assert_eq!(a["stats"]["mine"], 2, "{a}");

    let notes: Vec<String> = entries(&c, "t1").await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        notes,
        vec![
            "alex/app : Update README.md",
            "alex/app : feat: one",
            "alex/app : fix: two",
            "alex/lab : chore: lab",
            "alex/lab : fix: lab",
        ]
    );
    let lab = entries(&c, "t1")
        .await
        .into_iter()
        .find(|e| e.0.contains("lab"))
        .unwrap();
    assert_eq!((lab.1.as_str(), lab.2), ("2026-11-28T10:00:00.000Z", 120));
    // Another tile counts the same commits separately.
    link(&c, "t2", &fj, json!({})).await;
    assert_eq!(entries(&c, "t2").await.len(), 2);
    // Addresses typed in a link: only them, not the name.
    link(&c, "t2", &gl, json!({ "emails": "alex@example.org" })).await;
    let notes: Vec<String> = entries(&c, "t2").await.into_iter().map(|e| e.0).collect();
    assert!(
        notes.contains(&"alex/lab : chore: lab".to_string()),
        "{notes:?}"
    );
    assert!(
        !notes.contains(&"alex/lab : fix: lab".to_string()),
        "{notes:?}"
    );
}

#[tokio::test]
async fn trashed_commits_stay_out() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    let a = link(&c, "t1", &fj, json!({})).await;
    let id = lid(&a);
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
    patch(
        &c,
        &format!("{LINKS}/{id}/settings"),
        json!({ "emails": "alex@example.org, alex@work.example" }),
    )
    .await;
    let a = read_after(&c, fj["id"].as_str().unwrap(), 1, &a["last_sync_at"]).await;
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
            json!({ "kind": "svn", "instance": fj, "token": "x" }),
            "kind",
        ),
        (
            json!({ "kind": "forgejo", "instance": fj, "token": "  " }),
            "token",
        ),
        (
            json!({ "kind": "forgejo", "instance": "", "token": "x" }),
            "instance address",
        ),
        (
            json!({ "kind": "forgejo", "instance": "http://git.example.org", "token": "x" }),
            "https",
        ),
        (
            json!({ "kind": "forgejo", "instance": "10.0.0.1", "token": "x" }),
            "private address",
        ),
        (
            json!({ "kind": "forgejo", "instance": fj, "token": "wrong" }),
            "token refused",
        ),
        (
            json!({ "kind": "gitlab", "instance": server.url("ghe.example.org", "/nothing"), "token": "x" }),
            "token refused",
        ),
        (
            json!({ "kind": "forgejo", "instance": "https://git.example.org:1", "token": "x" }),
            "unreachable",
        ),
    ] {
        let (s, v) = post(&c, ACCOUNTS, body.clone()).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
        assert!(v["error"].as_str().unwrap().contains(why), "{body}: {v}");
    }
    let acc = account(&c, forgejo(&server)).await;
    for (body, status, why) in [
        (
            json!({ "tile_id": "nope", "account_id": acc["id"] }),
            StatusCode::BAD_REQUEST,
            "unknown tile",
        ),
        (
            json!({ "tile_id": "t1", "account_id": "nope" }),
            StatusCode::NOT_FOUND,
            "",
        ),
        (
            json!({ "tile_id": "t1", "account_id": acc["id"], "settings": { "since": "yesterday" } }),
            StatusCode::BAD_REQUEST,
            "date",
        ),
    ] {
        let (s, v) = post(&c, LINKS, body.clone()).await;
        assert_eq!(s, status, "{body}: {v}");
        assert!(
            v["error"].as_str().unwrap_or("").contains(why),
            "{body}: {v}"
        );
    }
    // A day is enough.
    let a = link(&c, "t1", &acc, json!({ "since": "2026-11-29" })).await;
    assert_eq!(a["stats"]["added"], 2);
}

#[tokio::test]
async fn a_failed_reading_is_shown() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-limited" }),
    )
    .await;
    let a = link(&c, "t1", &gh, json!({ "emails": "alex@example.org" })).await;
    assert!(a["last_error"].as_str().unwrap().contains("limite"), "{a}");
    // The figures of the last good reading (the one before the link) stay.
    assert_eq!(a["stats"]["links"], 0);
    assert!(entries(&c, "t1").await.is_empty());
}

#[tokio::test]
async fn a_link_needs_addresses_to_count() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    // GitLab here knows an address, a GitHub account only its noreply ones: both are enough.
    // A forge that knows none is only a link with addresses typed in.
    let acc = account(&c, forgejo(&server)).await;
    let (s, v) = post(
        &c,
        LINKS,
        json!({ "tile_id": "t1", "account_id": acc["id"], "settings": { "emails": " , ; " } }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(v["code"], "forge.emails_missing");
}

#[tokio::test]
async fn forge_routes_need_a_session() {
    let server = forges().await;
    let (state, _) = signed_in(&server).await;
    let mut c = Client::anonymous(&state);
    for (m, uri) in [
        ("GET", ACCOUNTS.to_string()),
        ("POST", ACCOUNTS.to_string()),
        ("DELETE", format!("{ACCOUNTS}/x")),
        ("POST", format!("{ACCOUNTS}/x/sync")),
        ("GET", LINKS.to_string()),
        ("POST", LINKS.to_string()),
        ("PATCH", format!("{LINKS}/x/settings")),
        ("POST", format!("{LINKS}/x/reimport")),
        ("DELETE", format!("{LINKS}/x")),
    ] {
        let body = (m == "POST" || m == "PATCH").then(|| json!({ "tile_id": "t1", "account_id": "a", "kind": "forgejo", "instance": "", "token": "", "emails": "" }));
        assert_eq!(
            c.send(m, &uri, body).await.status,
            StatusCode::UNAUTHORIZED,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn one_kind_of_external_data_per_tile() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    let none = serde_json::Map::new();
    // A calendar account (not read here: it is only there to be linked).
    let cal = state
        .db
        .insert_connector_account(uid, "calendar", "Gigs", &none, None)
        .await
        .unwrap();
    let fj = account(&c, forgejo(&server)).await;
    link(&c, "t1", &fj, json!({})).await;
    let (s, v) = post(
        &c,
        "/api/v1/connectors/calendar/links",
        json!({ "tile_id": "t1", "account_id": cal.id, "settings": { "calendar": "link" } }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(
        (v["code"].as_str(), v["args"]["connector"].as_str()),
        (Some("forge.tile_follows"), Some("forge")),
        "{v}"
    );

    // The other way round: a calendar first, then no forge account.
    state
        .db
        .insert_connector_link(uid, &cal.id, "calendar", "t2", &none)
        .await
        .unwrap();
    let (s, v) = post(
        &c,
        LINKS,
        json!({ "tile_id": "t2", "account_id": fj["id"], "settings": {} }),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert!(v["error"].as_str().unwrap().contains("calendar"), "{v}");
}

/// The raw events of a tile, as the app pulls them (live and trashed), and the erased ids.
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
        .map(|a| {
            a.iter()
                .map(|p| p["id"].as_str().unwrap().to_string())
                .collect()
        })
        .unwrap_or_default();
    (events, purged)
}

#[tokio::test]
async fn a_reimport_rebuilds_what_the_account_brought() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    let l = link(&c, "t1", &fj, json!({})).await;
    let (id, acc_id) = (lid(&l), fj["id"].as_str().unwrap().to_string());
    let (events, _) = raw(&c, "t1").await;
    assert_eq!(events.len(), 2);
    let two = events
        .iter()
        .find(|e| e["note"] == "alex/app : fix: two")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // The user trashes everything, and one event is typed by hand.
    let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
    let uid = me["user"]["id"].as_str().unwrap();
    assert_eq!(
        state
            .trash_sourced(uid, Some("t1"), |_| true)
            .await
            .unwrap(),
        2
    );
    let push =
        json!({ "changes": { "event": [event("by-hand", "t1", "1795600000001-0000-dev1")] } });
    c.req("POST", "/api/v1/changes", Some(push), None).await;
    assert_eq!(entries(&c, "t1").await.len(), 1);

    // Fewer addresses: "fix: two" is no longer the user's.
    let (s, _) = patch(
        &c,
        &format!("{LINKS}/{id}/settings"),
        json!({ "emails": "alex@example.org" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // Changing the addresses reads the account again, which leaves everything as it is.
    let p = read_after(&c, &acc_id, 1, &l["last_sync_at"]).await;
    assert_eq!(entries(&c, "t1").await.len(), 1);
    let (s, v) = post(&c, &format!("{LINKS}/{id}/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["account"]["syncing"], true);
    let a = read_after(&c, &acc_id, 1, &p["last_sync_at"]).await;
    assert!(a["last_error"].is_null(), "{a}");

    // The trashed one is back, the one that no longer matches is erased for good, and what
    // was typed by hand stays.
    let notes: Vec<_> = entries(&c, "t1").await.into_iter().map(|e| e.0).collect();
    assert_eq!(notes, ["alex/app : feat: one", "test"]);
    let (events, purged) = raw(&c, "t1").await;
    assert!(events.iter().all(|e| e["id"] != two.as_str()));
    assert!(purged.contains(&two));
    let back = events
        .iter()
        .find(|e| e["note"] == "alex/app : feat: one")
        .unwrap();
    assert!(back["deleted_at"].is_null());
    let src: Value = serde_json::from_str(back["source"].as_str().unwrap()).unwrap();
    assert_eq!(
        (src["kind"].clone(), src["login"].clone()),
        (json!("forgejo"), json!("alex"))
    );

    // The commit erased for good does not come back with the next reading.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a2 = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a2["stats"]["added"], 0);
    assert_eq!(entries(&c, "t1").await.len(), 2);

    // Unknown link.
    let (s, _) = post(&c, &format!("{LINKS}/nope/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn erased_commits_are_remembered_until_a_reimport() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    let l = link(&c, "t1", &fj, json!({})).await;
    let (id, acc_id) = (lid(&l), fj["id"].as_str().unwrap().to_string());
    let (events, _) = raw(&c, "t1").await;
    let two = events
        .iter()
        .find(|e| e["note"] == "alex/app : fix: two")
        .unwrap();
    let two_id = two["id"].as_str().unwrap().to_string();

    // The user erases an event for good (a device sends it as a purge).
    let purge = json!({ "changes": { "purge": [{ "id": two_id, "tbl": "event", "updated_at": "1795600000001-0000-dev1", "device_id": "dev1" }] } });
    c.req("POST", "/api/v1/changes", Some(purge), None).await;
    assert_eq!(entries(&c, "t1").await.len(), 1);

    // The next readings remember it: the commit stays out, and the account says how many.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, &acc_id, 1, &l["last_sync_at"]).await;
    assert_eq!(
        a["stats"]["erased"], 0,
        "a normal reading only looks at what is new"
    );
    // A reading from the start of the history sees them (here: the addresses changed).
    let (s, _) = patch(
        &c,
        &format!("{LINKS}/{id}/settings"),
        json!({ "emails": "alex@example.org, alex@work.example" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["erased"], 1, "{a}");
    assert_eq!(a["stats"]["added"], 0);
    assert_eq!(entries(&c, "t1").await.len(), 1);
    // The figure stays while the readings only look at what is new.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert_eq!(a["stats"]["erased"], 1, "{a}");

    // A reimport forgets it: the commit comes back, under another id, once.
    let (s, _) = post(&c, &format!("{LINKS}/{id}/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let b = read_after(&c, &acc_id, 1, &a["last_sync_at"]).await;
    assert!(b["last_error"].is_null(), "{b}");
    let notes: Vec<_> = entries(&c, "t1").await.into_iter().map(|e| e.0).collect();
    assert_eq!(notes, ["alex/app : feat: one", "alex/app : fix: two"]);
    let (events, _) = raw(&c, "t1").await;
    assert!(
        events.iter().all(|e| e["id"] != two_id.as_str()),
        "a new id, the old one stays erased"
    );

    // Read again: nothing is added twice, and nothing is remembered as erased.
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{acc_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let d = read_after(&c, &acc_id, 1, &b["last_sync_at"]).await;
    assert_eq!(
        (d["stats"]["added"].clone(), d["stats"]["erased"].clone()),
        (json!(0), json!(0))
    );
    assert_eq!(entries(&c, "t1").await.len(), 2);
}

#[tokio::test]
async fn the_engine_reads_forge_accounts_and_waits_after_failures() {
    use lifelog_server::accounts::Generic;
    use lifelog_server::connector::round;
    use lifelog_server::forge::Forge;
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-limited" }),
    )
    .await;
    link(&c, "t1", &gh, json!({ "emails": "alex@example.org" })).await;
    let id = gh["id"].as_str().unwrap();
    let live = Generic::<Forge>::new();
    // The first reading failed (rate limit): the next round reads it again, and when that
    // fails too the account waits a round. The error stays shown.
    assert!(state.engine.due("forge", id));
    round(&state, &live).await;
    let l = state.db.connector_account_by_id(id).await.unwrap().unwrap();
    assert!(l.last_error.is_some());
    assert!(!state.engine.due("forge", id));
    assert!(state.engine.due("forge", id));
    // Forgetting it (a manual reading) ends the wait.
    round(&state, &live).await;
    assert!(!state.engine.due("forge", id));
    state.engine.forget("forge", id);
    assert!(state.engine.due("forge", id));
    // Deleting the account ends the wait too.
    round(&state, &live).await;
    round(&state, &live).await;
    assert!(!state.engine.due("forge", id));
    assert_eq!(
        delete(&c, &format!("{ACCOUNTS}/{id}")).await.0,
        StatusCode::OK
    );
    assert!(state.engine.due("forge", id));
}

#[tokio::test]
async fn new_settings_start_over_but_keep_the_epoch_and_erasing_the_tile_unlinks_it() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let fj = account(&c, forgejo(&server)).await;
    let l = link(&c, "t1", &fj, json!({})).await;
    let id = lid(&l);
    let state_of = || async {
        state
            .db
            .connector_links_of(fj["id"].as_str().unwrap())
            .await
            .unwrap()
            .remove(0)
            .state
    };
    assert!(state_of().await["resume_at"].is_string());
    // A reimport moves to the next epoch.
    let (s, _) = post(&c, &format!("{LINKS}/{id}/reimport"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    let a = read_after(&c, fj["id"].as_str().unwrap(), 1, &l["last_sync_at"]).await;
    assert_eq!(state_of().await["epoch"], 1);
    // New settings: the reading starts over (no `resume_at` until it ends) and the epoch stays.
    let (s, _) = patch(
        &c,
        &format!("{LINKS}/{id}/settings"),
        json!({ "since": "2026-11-01" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    read_after(&c, fj["id"].as_str().unwrap(), 1, &a["last_sync_at"]).await;
    assert_eq!(state_of().await["epoch"], 1);

    // Erasing the tile for good takes its link with it.
    let purge = json!({ "changes": { "purge": [{ "id": "t1", "tbl": "tile", "updated_at": "1895600000000-0000-dev1", "device_id": "dev1" }] } });
    c.req("POST", "/api/v1/changes", Some(purge), None).await;
    let (_, v, _) = c.req("GET", LINKS, None, None).await;
    assert_eq!(v["links"], json!([]));
}

#[tokio::test]
async fn github_commits_to_other_repositories_are_found_by_search() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-search" }),
    )
    .await;
    // No address typed: the commit made with a laptop address counts through the account's login.
    let a = link(
        &c,
        "t1",
        &gh,
        json!({ "since": "2026-11-01T00:00:00+01:00" }),
    )
    .await;
    let notes: Vec<String> = entries(&c, "t1").await.into_iter().map(|e| e.0).collect();
    assert!(
        notes.iter().any(|n| n.contains("NixOS/nixpkgs")),
        "{notes:?}"
    );
    assert_eq!(
        notes.iter().filter(|n| n.contains("NixOS/nixpkgs")).count(),
        1,
        "found twice, counted once"
    );
    assert!(
        !notes.iter().any(|n| n.contains("other")),
        "someone else's commit"
    );
    // alex/app's commit comes from the repository listing, and the search brings it again: once.
    assert_eq!(a["stats"]["mine"], 3, "{a}");
}

#[tokio::test]
async fn github_search_reads_the_whole_history_once_then_only_what_is_new() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-history" }),
    )
    .await;
    let asked = || {
        SEARCHES
            .lock()
            .unwrap()
            .iter()
            .filter(|(a, _)| a == "Bearer gh-history")
            .map(|(_, q)| q.clone())
            .collect::<Vec<_>>()
    };
    let l = link(&c, "t1", &gh, json!({ "since": "2026-11-01" })).await;
    // The first reading goes back to the start of the history, and says it is done.
    assert!(asked()[0].contains("2026-11-01.."), "{:?}", asked());
    let account_id = gh["id"].as_str().unwrap();
    let link_state = || async {
        state
            .db
            .connector_links_of(account_id)
            .await
            .unwrap()
            .remove(0)
            .state
    };
    assert_eq!(link_state().await["search_back"], Value::Null);
    // The diagnostic panel says the history is read.
    let path = format!("{ACCOUNTS}/{account_id}/diagnostics");
    let (_, d, _) = c.req("GET", &path, None, None).await;
    assert_eq!(
        d["readings"][0]["details"]["history"]["items"][0]["label"],
        "✓"
    );

    // A link read before the search existed has no such mark: its next reading brings the history.
    let old = json!({ "epoch": 0, "resume_at": "2026-12-15T00:00:00Z", "erased": 0 });
    set_state(&state, account_id, &old).await;
    let n = asked().len();
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{account_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    read_after(&c, account_id, 1, &l["last_sync_at"]).await;
    assert!(asked()[n].contains("2026-11-01.."), "{:?}", asked());
    assert_eq!(link_state().await["search_back"], Value::Null);

    // Then it only looks at the last two days before the previous reading.
    let n = asked().len();
    let again = link_state().await["resume_at"].clone();
    set_state(
        &state,
        account_id,
        &json!({ "epoch": 0, "resume_at": again, "erased": 0, "search_back": null }),
    )
    .await;
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{account_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    for _ in 0..300 {
        if asked().len() > n {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!asked()[n].contains("2026-11-01"), "{:?}", asked());
}

#[tokio::test]
async fn a_failed_search_leaves_the_history_to_read_next_time() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let gh = account(
        &c,
        json!({ "kind": "github", "instance": "ghe.example.org", "token": "gh-nosearch" }),
    )
    .await;
    let a = link(&c, "t1", &gh, json!({ "since": "2026-11-01" })).await;
    assert_eq!(a["stats"]["mine"], 1, "the repositories were read: {a}");
    let st = state
        .db
        .connector_links_of(gh["id"].as_str().unwrap())
        .await
        .unwrap()
        .remove(0)
        .state;
    assert!(st["resume_at"].is_string());
    // Not `null` (done): the next reading tries again from the start.
    assert!(st.get("search_back").is_none(), "{st}");
}

#[tokio::test]
async fn a_link_read_under_an_older_rule_reads_its_whole_history_again() {
    let server = forges().await;
    let (state, c) = signed_in(&server).await;
    let gl = account(
        &c,
        json!({ "kind": "gitlab", "instance": server.url("lab.example.org", ""), "token": "gl-rule" }),
    )
    .await;
    link(&c, "t1", &gl, json!({})).await;
    let account_id = gl["id"].as_str().unwrap();
    let link_state = || async {
        state
            .db
            .connector_links_of(account_id)
            .await
            .unwrap()
            .remove(0)
            .state
    };
    // The first reading brings everything and notes the rule.
    assert_eq!(GL_SINCE.lock().unwrap()[0], "");
    assert_eq!(link_state().await["rule"], 2);

    // A link read under the rule before this one (no `rule` kept): the next reading starts over,
    // the two days of overlap would never bring what the new rule adds.
    let old = json!({ "epoch": 0, "resume_at": "2026-12-16T00:00:00Z", "erased": 0 });
    set_state(&state, account_id, &old).await;
    let n = GL_SINCE.lock().unwrap().len();
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{account_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    for _ in 0..300 {
        if GL_SINCE.lock().unwrap().len() > n && link_state().await["rule"] == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(GL_SINCE.lock().unwrap()[n], "", "the whole history");

    // Under the current rule, only what is new: the repository untouched since is not even read.
    let (_, list, _) = c.req("GET", ACCOUNTS, None, None).await;
    let before = list["accounts"][0]["last_sync_at"].clone();
    let n = GL_SINCE.lock().unwrap().len();
    let (s, _) = post(&c, &format!("{ACCOUNTS}/{account_id}/sync"), json!({})).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    read_after(&c, account_id, 1, &before).await;
    assert_eq!(GL_SINCE.lock().unwrap().len(), n);
}

#[tokio::test]
async fn the_diagnostics_list_the_repositories_and_the_authors_left_out() {
    let server = forges().await;
    let (_, c) = signed_in(&server).await;
    // Typed addresses: the commit under his name with another address is left out, and so is another author's.
    let gl = account(
        &c,
        json!({ "kind": "gitlab", "instance": server.url("lab.example.org", ""), "token": "gl-token" }),
    )
    .await;
    link(&c, "t1", &gl, json!({ "emails": "alex@example.org" })).await;
    let path = format!("{ACCOUNTS}/{}/diagnostics", gl["id"].as_str().unwrap());
    let (s, d, _) = c.req("GET", &path, None, None).await;
    assert_eq!(s, StatusCode::OK, "{d}");
    let det = &d["readings"][0]["details"];
    let labels = |k: &str| -> Vec<String> {
        det[k]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["label"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(
        labels("left_out"),
        [
            "alex dupont <alex@laptop.lan>",
            "someone else <bob@example.org>"
        ]
    );
    assert_eq!(labels("repos"), ["alex/lab"]);
    // One commit of his among the three seen.
    assert_eq!(det["repos"]["items"][0]["sub"], "1 / 3");
    // No GitHub search for GitLab.
    assert!(det.get("history").is_none(), "{det}");
}

/// A Forgejo for the rules every connector follows (`common/contract.rs`).
struct Contract {
    more: More,
    account: contract::Account,
    _server: Server,
}

impl Subject for Contract {
    const ID: &'static str = "forge";

    async fn start() -> (Self, Client) {
        let more = More::default();
        let server = forges_on(|app| {
            more.over(app, |req| {
                let first = query(req, "page").as_deref() == Some("1");
                (first && req.uri().path() == "/api/v1/repos/alex/app/commits").then(|| {
                    let mine = |sha: &str, email: &str, at: &str, message: &str| {
                        gh_commit(sha, email, &format!("2026-11-{at}:00+01:00"), message)
                    };
                    Json(json!([
                        mine(
                            MIRRORED,
                            "alex@example.org",
                            "30T09:00",
                            "feat: one\n\nbody"
                        ),
                        mine("bbbb02", "alex@work.example", "29T22:30", "fix: two"),
                        mine("ffff09", "alex@example.org", "28T09:00", "feat: three"),
                    ]))
                    .into_response()
                })
            })
        })
        .await;
        let (_state, c) = signed_in(&server).await;
        let account = contract::Account::add(&c, Self::ID, forgejo(&server)).await;
        let s = Contract {
            more,
            account,
            _server: server,
        };
        (s, c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        self.account.link(c, tile, json!({})).await;
    }
    async fn read_again(&self, c: &Client, _tile: &str) {
        // New settings read the whole history again.
        self.account.set(c, json!({ "since": "2026-11-01" })).await;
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
        (json!({ "since": "2026-11-30" }), json!({}))
    }
}

contract!(Contract, live);
