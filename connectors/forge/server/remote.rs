//! Reading a forge's REST API: who the token belongs to, its repositories, their commits.
//!
//! GitHub, GitLab and Forgejo (or Gitea) each have their own API, with the same three
//! questions. Only the default branch of each repository is read: a branch that is rebased
//! before it is merged would otherwise count its commits twice, under two SHAs.

use crate::net::check_url;
use crate::error::{coded, Coded};
use anyhow::Result;
use chrono::{DateTime, FixedOffset, SecondsFormat, Utc};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

/// Most pages read for one list (repositories, or the commits of one repository).
const MAX_PAGES: u32 = 100;
/// Times a request answered "429 too many requests" is repeated, and the longest wait (seconds)
/// between two of them.
const MAX_RETRIES: u32 = 3;
const MAX_RETRY_WAIT: u64 = 20;
/// GitHub's commit search allows 30 requests a minute and shows at most 1000 results a query:
/// the searches are spaced, and a period with more results is cut in two.
const SEARCH_PAUSE: std::time::Duration = std::time::Duration::from_millis(2100);
const SEARCH_WINDOW: u64 = 1000;
const MAX_SEARCHES: u32 = 120;

/// What a search brought, and where it stopped.
#[derive(Debug, Default)]
pub struct Searched {
    pub commits: Vec<Commit>,
    /// The end of the older part that is still to read (`None`: the whole period was read).
    pub back: Option<DateTime<Utc>>,
    /// Calls made.
    pub calls: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Github,
    Gitlab,
    /// Forgejo, and Gitea (same API).
    Forgejo,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Github => "github",
            Kind::Gitlab => "gitlab",
            Kind::Forgejo => "forgejo",
        }
    }

    pub fn parse(s: &str) -> Option<Kind> {
        match s {
            "github" => Some(Kind::Github),
            "gitlab" => Some(Kind::Gitlab),
            "forgejo" => Some(Kind::Forgejo),
            _ => None,
        }
    }

    /// How the forge is named to the user.
    pub fn label(self) -> &'static str {
        match self {
            Kind::Github => "GitHub",
            Kind::Gitlab => "GitLab",
            Kind::Forgejo => "Forgejo",
        }
    }

    /// The instance when none is given.
    pub fn default_url(self) -> Option<&'static str> {
        match self {
            Kind::Github => Some("https://github.com"),
            Kind::Gitlab => Some("https://gitlab.com"),
            Kind::Forgejo => None,
        }
    }
}

/// The owner of a token.
#[derive(Debug, Clone, Serialize)]
pub struct Me {
    pub login: String,
    /// The profile's display name (lowercase), what commits made with another address often share.
    pub name: String,
    /// Addresses the forge knows for the account (lowercase, without duplicates).
    pub emails: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Repo {
    /// `owner/name`.
    pub name: String,
    /// What the API calls it by (GitLab: its number; elsewhere `owner/name`).
    pub key: String,
    pub branch: String,
    /// Last push (or activity): a repository untouched since the last reading is skipped.
    pub active_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone)]
pub struct Commit {
    pub sha: String,
    pub repo: String,
    /// First line of the message.
    pub title: String,
    pub email: String,
    /// Name of the author as the commit says it (lowercase).
    pub author: String,
    /// The account the forge says made it, when the list tells (GitHub, Forgejo): it matches
    /// whatever address the commit was made with.
    pub login: Option<String>,
    pub at: DateTime<FixedOffset>,
    pub url: Option<String>,
}

/// A forge account, ready to be asked.
pub struct Remote<'a> {
    pub http: &'a reqwest::Client,
    pub kind: Kind,
    /// Root of the API (`https://api.github.com`, `https://gitlab.com/api/v4`…).
    pub api: Url,
    pub token: &'a str,
    /// Calls and pause of one search reading (the constants, except in tests).
    pub search: SearchBudget,
}

/// How much of GitHub's commit search one reading may use.
#[derive(Debug, Clone, Copy)]
pub struct SearchBudget {
    pub calls: u32,
    pub pause: std::time::Duration,
}

impl Default for SearchBudget {
    fn default() -> Self {
        Self {
            calls: MAX_SEARCHES,
            pause: SEARCH_PAUSE,
        }
    }
}

/// The instance address as typed (`git.example.org`, `https://git.example.org/`), cleaned up.
pub fn instance(kind: Kind, raw: &str) -> Result<Url> {
    let raw = raw.trim();
    let raw = if raw.is_empty() {
        kind.default_url()
            .ok_or_else(|| coded("forge.instance_missing", "give the instance address"))?
            .to_string()
    } else if raw.contains("://") {
        raw.to_string()
    } else {
        format!("https://{raw}")
    };
    let mut url = check_url(&raw)?;
    url.set_query(None);
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/').to_string();
    url.set_path(&path);
    Ok(url)
}

/// Root of the API of an instance.
pub fn api_root(kind: Kind, base: &Url) -> Result<Url> {
    let host = base.host_str().unwrap_or_default();
    let base = base.as_str().trim_end_matches('/');
    let root = match kind {
        Kind::Github if host == "github.com" || host == "www.github.com" => {
            "https://api.github.com".to_string()
        }
        // GitHub Enterprise Server.
        Kind::Github => format!("{base}/api/v3"),
        Kind::Gitlab => format!("{base}/api/v4"),
        Kind::Forgejo => format!("{base}/api/v1"),
    };
    Ok(Url::parse(root.trim_end_matches('/'))?)
}

fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn date(v: &Value) -> Option<DateTime<FixedOffset>> {
    DateTime::parse_from_rfc3339(v.as_str()?).ok()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

/// The first line of a commit message, at most 200 characters.
pub fn title(message: &str) -> String {
    let line = message.lines().next().unwrap_or("").trim();
    let mut s: String = line.chars().take(200).collect();
    if line.chars().count() > 200 {
        s.push('…');
    }
    s
}

/// A network error without its URL (paths name private repositories).
fn hide(e: reqwest::Error) -> anyhow::Error {
    let (why, text) = if crate::net::refused(&e) {
        ("private", "private address refused: the administrator must allow it in allow_private_hosts")
    } else if e.is_timeout() {
        ("timeout", "timed out")
    } else if e.is_connect() {
        ("connect", "cannot connect")
    } else {
        ("network", "network error")
    };
    Coded::new("forge.unreachable", format!("forge unreachable ({text})"))
        .with("why", why)
        .into()
}

impl Remote<'_> {
    fn url(&self, path: &str, query: &[(&str, String)]) -> Url {
        let mut url = self.api.clone();
        url.set_path(&format!("{}{path}", self.api.path().trim_end_matches('/')));
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        url
    }

    /// GET a JSON document. `Ok(None)` for answers that mean "nothing here" (an empty
    /// repository, or a page the token may not see).
    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Option<Value>> {
        let url = self.url(path, query);
        let req = self.http.get(url).header("Accept", "application/json");
        let req = match self.kind {
            Kind::Github => req
                .bearer_auth(self.token)
                .header("X-GitHub-Api-Version", "2022-11-28"),
            Kind::Gitlab => req.header("PRIVATE-TOKEN", self.token),
            Kind::Forgejo => req.header("Authorization", format!("token {}", self.token)),
        };
        // A 429 asks to wait (`Retry-After`, GitLab sends it without any `x-ratelimit-*`
        // header): wait a little and try again before giving up on the reading.
        let mut tries = 0;
        let res = loop {
            let attempt = req.try_clone().expect("a body-less request");
            let res = attempt.send().await.map_err(hide)?;
            if res.status() != StatusCode::TOO_MANY_REQUESTS || tries >= MAX_RETRIES {
                break res;
            }
            tries += 1;
            let wait = res
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(2u64.pow(tries));
            tokio::time::sleep(std::time::Duration::from_secs(wait.min(MAX_RETRY_WAIT))).await;
        };
        let status = res.status();
        tracing::debug!("forge {} {path} -> {status}", self.kind.as_str());
        match status {
            s if s.is_success() => {
                let v: Value = res
                    .json()
                    .await
                    .map_err(|_| coded("forge.unreadable", "unreadable answer from the forge"))?;
                Ok(Some(v))
            }
            StatusCode::UNAUTHORIZED => Err(coded(
                "forge.token_refused",
                "token refused: check it or create a new one",
            )),
            StatusCode::CONFLICT | StatusCode::NOT_FOUND => Ok(None),
            StatusCode::TOO_MANY_REQUESTS => Err(coded(
                "forge.rate_limited",
                "the forge's request limit is reached, trying again later",
            )),
            StatusCode::FORBIDDEN
                if res
                    .headers()
                    .get("x-ratelimit-remaining")
                    .is_some_and(|v| v == "0") =>
            {
                Err(coded(
                    "forge.rate_limited",
                    "the forge's request limit is reached, trying again later",
                ))
            }
            StatusCode::FORBIDDEN => Ok(None),
            s => Err(
                Coded::new("forge.status", format!("the forge answered {}", s.as_u16()))
                    .with("status", s.as_u16())
                    .into(),
            ),
        }
    }

    /// Every page of a list, until `keep` says to stop or a short page ends it.
    async fn pages(
        &self,
        path: &str,
        query: &[(&str, String)],
        mut keep: impl FnMut(&Value) -> bool,
    ) -> Result<Vec<Value>> {
        let per_page = if self.kind == Kind::Forgejo { 50 } else { 100 };
        let size_key = if self.kind == Kind::Forgejo {
            "limit"
        } else {
            "per_page"
        };
        let mut out = Vec::new();
        for page in 1..=MAX_PAGES {
            let mut q = query.to_vec();
            q.push((size_key, per_page.to_string()));
            q.push(("page", page.to_string()));
            let Some(Value::Array(items)) = self.get(path, &q).await? else {
                break;
            };
            let n = items.len();
            let mut more = true;
            for it in items {
                if keep(&it) {
                    out.push(it);
                } else {
                    more = false;
                }
            }
            if !more || n < per_page {
                break;
            }
        }
        Ok(out)
    }

    /// Who the token belongs to, and the addresses the forge knows for them.
    pub async fn me(&self) -> Result<Me> {
        let user = self.get("/user", &[]).await?.ok_or_else(|| {
            coded(
                "forge.token_no_access",
                "token refused: it gives no access to the account",
            )
        })?;
        let login_key = if self.kind == Kind::Gitlab {
            "username"
        } else {
            "login"
        };
        let login = text(&user[login_key])
            .filter(|s| !s.is_empty())
            .ok_or_else(|| coded("forge.unreadable", "unreadable answer from the forge"))?;
        let mut emails: Vec<String> = ["email", "commit_email", "public_email"]
            .iter()
            .filter_map(|k| text(&user[*k]))
            .collect();
        // Needs a scope some tokens do not have: then the profile's address is all we know.
        if let Some(Value::Array(list)) = self.get("/user/emails", &[]).await.ok().flatten() {
            emails.extend(list.iter().filter_map(|e| text(&e["email"])));
        }
        if self.kind == Kind::Github {
            // Commits made from the web interface, or with the address kept private.
            if let Some(id) = user["id"].as_i64() {
                emails.push(format!("{id}+{login}@users.noreply.github.com"));
            }
            emails.push(format!("{login}@users.noreply.github.com"));
        }
        Ok(Me {
            name: text(&user["name"]).unwrap_or_default().trim().to_lowercase(),
            login,
            emails: clean_emails(emails),
        })
    }

    /// The repositories of the account (owned, or where it takes part), active since `since`.
    pub async fn repos(&self, since: Option<DateTime<Utc>>) -> Result<Vec<Repo>> {
        let recent = |t: Option<DateTime<Utc>>| match (since, t) {
            (Some(s), Some(t)) => t >= s,
            _ => true,
        };
        let items = match self.kind {
            Kind::Github => {
                // Most recently pushed first: the list stops at the first one too old.
                self.pages(
                    "/user/repos",
                    &[("sort", "pushed".into()), ("direction", "desc".into())],
                    |r| recent(date(&r["pushed_at"]).map(|t| t.to_utc())),
                )
                .await?
            }
            Kind::Gitlab => {
                self.pages(
                    "/projects",
                    &[
                        ("membership", "true".into()),
                        ("simple", "true".into()),
                        ("order_by", "last_activity_at".into()),
                        ("sort", "desc".into()),
                    ],
                    |r| recent(date(&r["last_activity_at"]).map(|t| t.to_utc())),
                )
                .await?
            }
            Kind::Forgejo => self.pages("/user/repos", &[], |_| true).await?,
        };
        let mut out = Vec::new();
        for r in items {
            let (name, key, active) = match self.kind {
                Kind::Gitlab => (
                    text(&r["path_with_namespace"]),
                    r["id"].as_i64().map(|i| i.to_string()),
                    &r["last_activity_at"],
                ),
                Kind::Github => (
                    text(&r["full_name"]),
                    text(&r["full_name"]),
                    &r["pushed_at"],
                ),
                Kind::Forgejo => (
                    text(&r["full_name"]),
                    text(&r["full_name"]),
                    &r["updated_at"],
                ),
            };
            let (Some(name), Some(key), Some(branch)) = (name, key, text(&r["default_branch"]))
            else {
                continue; // an empty repository has no branch yet
            };
            if r["empty"].as_bool() == Some(true) {
                continue;
            }
            let active_at = date(active).map(|t| t.to_utc());
            if !recent(active_at) {
                continue;
            }
            out.push(Repo {
                name,
                key,
                branch,
                active_at,
            });
        }
        Ok(out)
    }

    /// The commits GitHub attributes to `login` anywhere in public code, in repositories the account
    /// is not a member of too (a pull request merged into someone else's project, a fork): the
    /// repository listing cannot see them. Search only knows default branches of public
    /// repositories, and a result window is limited, so a period with too many results is cut in two.
    /// A reading makes at most [`SearchBudget::calls`] calls in all (the search is limited to 30 a
    /// minute), `calls_left` for this one: when that is not enough, `back` is the end of the older part still to read, and the caller asks again from there.
    pub async fn search_commits(
        &self,
        login: &str,
        from: DateTime<Utc>,
        until: DateTime<Utc>,
        calls_left: u32,
    ) -> Result<Searched> {
        if self.kind != Kind::Github {
            return Ok(Searched::default());
        }
        let day = |t: DateTime<Utc>| t.format("%Y-%m-%d").to_string();
        // Newest period first (the stack pops the later half), so what is left when the budget of
        // calls runs out is the oldest part and the next reading can carry on from there.
        let mut todo = vec![(from, until)];
        let mut out = Vec::new();
        let mut calls = 0;
        while let Some((a, b)) = todo.pop() {
            let q = format!("author:{login} author-date:{}..{}", day(a), day(b));
            let mut page = 1;
            loop {
                if calls >= calls_left {
                    todo.push((a, b));
                    let back = todo.iter().map(|(_, b)| *b).max();
                    return Ok(Searched {
                        commits: out,
                        back,
                        calls,
                    });
                }
                if calls > 0 {
                    tokio::time::sleep(self.search.pause).await;
                }
                calls += 1;
                let query = [
                    ("q", q.clone()),
                    ("sort", "author-date".into()),
                    ("per_page", "100".into()),
                    ("page", page.to_string()),
                ];
                let Some(v) = self.get("/search/commits", &query).await? else {
                    break;
                };
                let total = v["total_count"].as_u64().unwrap_or(0);
                if page == 1 && total > SEARCH_WINDOW && day(a) != day(b) {
                    let mid = a + (b - a) / 2;
                    todo.push((a, mid));
                    todo.push((mid, b));
                    break;
                }
                let items = v["items"].as_array().cloned().unwrap_or_default();
                out.extend(items.iter().filter_map(|c| {
                    Some(Commit {
                        sha: text(&c["sha"])?.to_lowercase(),
                        repo: text(&c["repository"]["full_name"])?,
                        title: title(&text(&c["commit"]["message"])?),
                        email: text(&c["commit"]["author"]["email"])?.trim().to_lowercase(),
                        author: text(&c["commit"]["author"]["name"])
                            .unwrap_or_default()
                            .trim()
                            .to_lowercase(),
                        login: text(&c["author"]["login"]).map(|l| l.to_lowercase()),
                        at: date(&c["commit"]["author"]["date"])?,
                        url: text(&c["html_url"]),
                    })
                }));
                if items.len() < 100 || (page as u64) * 100 >= total.min(SEARCH_WINDOW) {
                    break;
                }
                page += 1;
            }
        }
        Ok(Searched {
            commits: out,
            back: None,
            calls,
        })
    }

    /// Commits of the default branch committed since `since` (all of them without it).
    pub async fn commits(&self, repo: &Repo, since: Option<DateTime<Utc>>) -> Result<Vec<Commit>> {
        let mut q = Vec::new();
        if let Some(s) = since {
            q.push(("since", iso(s)));
        }
        let items = match self.kind {
            Kind::Gitlab => {
                q.push(("ref_name", repo.branch.clone()));
                let path = format!("/projects/{}/repository/commits", repo.key);
                self.pages(&path, &q, |_| true).await?
            }
            Kind::Github | Kind::Forgejo => {
                q.push(("sha", repo.branch.clone()));
                if self.kind == Kind::Forgejo {
                    for k in ["stat", "verification", "files"] {
                        q.push((k, "false".into()));
                    }
                }
                let path = format!("/repos/{}/commits", repo.key);
                self.pages(&path, &q, |_| true).await?
            }
        };
        Ok(items
            .iter()
            .filter_map(|c| {
                let (sha, message, email, at, url) = match self.kind {
                    Kind::Gitlab => (
                        text(&c["id"])?,
                        text(&c["message"]).or_else(|| text(&c["title"]))?,
                        text(&c["author_email"])?,
                        date(&c["authored_date"])?,
                        text(&c["web_url"]),
                    ),
                    Kind::Github | Kind::Forgejo => (
                        text(&c["sha"])?,
                        text(&c["commit"]["message"])?,
                        text(&c["commit"]["author"]["email"])?,
                        date(&c["commit"]["author"]["date"])?,
                        text(&c["html_url"]),
                    ),
                };
                Some(Commit {
                    sha: sha.to_lowercase(),
                    repo: repo.name.clone(),
                    title: title(&message),
                    email: email.trim().to_lowercase(),
                    author: match self.kind {
                        Kind::Gitlab => text(&c["author_name"]),
                        _ => text(&c["commit"]["author"]["name"]),
                    }
                    .unwrap_or_default()
                    .trim()
                    .to_lowercase(),
                    login: match self.kind {
                        Kind::Gitlab => None,
                        _ => text(&c["author"]["login"]).map(|l| l.to_lowercase()),
                    },
                    at,
                    url,
                })
            })
            .collect())
    }
}

/// Addresses as compared: trimmed, lowercase, each once, in their first order.
pub fn clean_emails(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for e in list {
        let e = e.trim().to_lowercase();
        if e.contains('@') && !out.contains(&e) {
            out.push(e);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instances() {
        let gh = instance(Kind::Github, "").unwrap();
        assert_eq!(gh.as_str(), "https://github.com/");
        assert_eq!(
            api_root(Kind::Github, &gh).unwrap().as_str(),
            "https://api.github.com/"
        );
        let fj = instance(Kind::Forgejo, " git.example.org/ ").unwrap();
        assert_eq!(
            api_root(Kind::Forgejo, &fj).unwrap().as_str(),
            "https://git.example.org/api/v1"
        );
        let gl = instance(Kind::Gitlab, "https://example.org/gitlab/?x=1").unwrap();
        assert_eq!(
            api_root(Kind::Gitlab, &gl).unwrap().as_str(),
            "https://example.org/gitlab/api/v4"
        );
        let ghe = instance(Kind::Github, "https://ghe.example.org").unwrap();
        assert_eq!(
            api_root(Kind::Github, &ghe).unwrap().as_str(),
            "https://ghe.example.org/api/v3"
        );
        assert!(instance(Kind::Forgejo, "").is_err());
        assert!(instance(Kind::Forgejo, "http://git.example.org").is_err());
        assert!(instance(Kind::Forgejo, "192.168.1.2").is_err());
        assert_eq!(Kind::parse("gitlab"), Some(Kind::Gitlab));
        assert_eq!(Kind::parse("svn"), None);
    }

    #[test]
    fn titles_and_emails() {
        assert_eq!(title("fix: things\n\nlong body"), "fix: things");
        assert_eq!(title(""), "");
        assert_eq!(title(&"a".repeat(250)).chars().count(), 201);
        assert_eq!(
            clean_emails(vec![
                " A@B.org ".into(),
                "a@b.org".into(),
                "nope".into(),
                "c@d.org".into()
            ]),
            vec!["a@b.org", "c@d.org"]
        );
    }

    #[tokio::test]
    async fn a_search_that_runs_out_of_calls_says_where_to_carry_on() {
        use axum::{routing::get, Json, Router};
        use chrono::TimeZone;
        // A period longer than 100 days has too many results: each call cuts it in two.
        let app = Router::new().route(
            "/search/commits",
            get(
                |axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>| async move {
                    let range = q["q"].split("author-date:").nth(1).unwrap().to_string();
                    let (a, b) = range.split_once("..").unwrap();
                    let day = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap();
                    let long = (day(b) - day(a)).num_days() > 100;
                    Json(serde_json::json!({ "total_count": if long { 5000 } else { 0 }, "items": [] }))
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::new();
        let mut r = Remote {
            http: &http,
            kind: Kind::Github,
            api,
            token: "t",
            search: SearchBudget {
                calls: 10,
                pause: std::time::Duration::ZERO,
            },
        };
        let from = Utc.with_ymd_and_hms(2020, 1, 1, 0, 0, 0).unwrap();
        let until = Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap();
        let found = r.search_commits("alex", from, until, r.search.calls).await.unwrap();
        // The newest parts were read first: what is left is older, and ends before the end of the period.
        let back = found.back.expect("not finished");
        assert!(back > from && back < until, "{back}");
        // With enough calls on a period that fits one result window, it ends.
        r.search.calls = 100;
        let day = Utc.with_ymd_and_hms(2024, 1, 1, 12, 0, 0).unwrap();
        let found = r.search_commits("alex", day, day, r.search.calls).await.unwrap();
        assert!(found.back.is_none());
        // GitLab has no such search.
        r.kind = Kind::Gitlab;
        assert!(r.search_commits("alex", from, until, r.search.calls).await.unwrap().back.is_none());
    }
}
