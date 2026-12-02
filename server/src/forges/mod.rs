//! Forge accounts, and the trackers they feed: each commit of the user becomes an entry.
//!
//! A user adds each forge account once (GitHub, GitLab, Forgejo/Gitea, with a read-only
//! token), in the general settings. A tracker then links one or more of them, each with
//! its own author addresses and start date. The server reads each link every [`INTERVAL`]
//! with a read-only token, and writes one entry per commit through the normal merge, so they
//! reach every device on the next sync. Only commits whose author address is one of the
//! account's count, and only on the default branch of each repository.
//!
//! An entry's id comes from the tracker and the commit's SHA: reading again never makes
//! duplicates, and a commit pushed to two forges (a mirror) counts once. A commit entry put
//! in the trash, or deleted for good, is not brought back.

pub mod remote;
pub mod routes;

use crate::db::{now, ChangeSet, Db, Row};
use crate::AppState;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Offset, SecondsFormat, TimeZone, Utc};
use remote::{Commit, Kind, Remote};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row as _;
use std::collections::HashSet;
use std::time::Duration;

/// How often the server reads each linked account.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);

/// How far back a reading looks before the previous one: commits pushed late (a branch
/// merged today with yesterday's dates) are still found. Duplicates are skipped by id.
const OVERLAP: chrono::TimeDelta = chrono::TimeDelta::days(2);

/// Id of the entry made from a commit.
pub fn event_id(tracker_id: &str, sha: &str) -> String {
    let d =
        Sha256::digest(format!("lifelog-commit\n{tracker_id}\n{}", sha.to_lowercase()).as_bytes());
    let mut b = [0u8; 16];
    b.copy_from_slice(&d[..16]);
    b[6] = (b[6] & 0x0f) | 0x80; // UUID version 8 (custom)
    b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
    uuid::Uuid::from_bytes(b).to_string()
}

fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A forge account of a user, as the app sees it. The token never leaves the server.
#[derive(Debug, Clone, Serialize)]
pub struct ForgeAccount {
    pub id: String,
    pub kind: String,
    pub base_url: String,
    pub login: String,
    /// Addresses the forge knows for the account.
    pub emails: Vec<String>,
    pub created_at: String,
}

/// A forge account feeding a tracker, as the app sees it (with its account's name).
#[derive(Debug, Clone, Serialize)]
pub struct Link {
    pub id: String,
    pub tracker_id: String,
    pub account_id: String,
    pub kind: String,
    pub base_url: String,
    pub login: String,
    /// Author addresses that count.
    pub emails: Vec<String>,
    pub since: Option<String>,
    pub created_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub stats: Option<Value>,
    #[serde(skip)]
    pub(crate) user_id: String,
    #[serde(skip)]
    secret: String,
    #[serde(skip)]
    resume_at: Option<String>,
}

impl Link {
    fn kind(&self) -> Result<Kind> {
        Kind::parse(&self.kind).ok_or_else(|| anyhow!("forge inconnue"))
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    /// Repositories read this time.
    pub repos: u32,
    /// Commits of the user seen this time.
    pub mine: u32,
    pub added: u32,
}

fn parse_utc(s: Option<&str>) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s?).ok().map(|t| t.to_utc())
}

/// What the entry's `source` says: where the commit is, and the note LifeLog wrote.
/// `kind`, `host` and `login` say which account it is, even once the account is gone.
fn source_json(acc: &Link, c: &Commit, note: &str) -> String {
    json!({
        "forge": acc.account_id, "kind": acc.kind, "host": host_of(&acc.base_url), "login": acc.login,
        "repo": c.repo, "sha": c.sha, "url": c.url, "note": note,
    })
    .to_string()
}

fn host_of(base_url: &str) -> String {
    base_url
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

/// The entries to add for these commits (the ones already there, even trashed, are skipped).
pub fn plan(
    state: &AppState,
    acc: &Link,
    commits: &[Commit],
    known: &HashSet<String>,
) -> ChangeSet {
    let tracker_id = acc.tracker_id.as_str();
    let mut out = ChangeSet::default();
    let mut seen = HashSet::new();
    let now_s = iso(Utc::now());
    for c in commits {
        let id = event_id(tracker_id, &c.sha);
        if known.contains(&id) || !seen.insert(id.clone()) {
            continue;
        }
        let at = c.at.to_utc();
        // GitHub gives every date in UTC: then the server's zone says the local time.
        let offset = if c.at.offset().local_minus_utc() != 0 {
            i64::from(c.at.offset().local_minus_utc() / 60)
        } else {
            i64::from(
                state
                    .config
                    .timezone
                    .offset_from_utc_datetime(&at.naive_utc())
                    .fix()
                    .local_minus_utc()
                    / 60,
            )
        };
        let note = if c.title.is_empty() {
            c.repo.clone()
        } else {
            format!("{} : {}", c.repo, c.title)
        };
        let mut row = Row::new();
        row.insert("id".into(), json!(id));
        row.insert("tracker_id".into(), json!(tracker_id));
        row.insert("occurred_at".into(), json!(iso(at)));
        row.insert("tz_offset".into(), json!(offset));
        row.insert("measures".into(), Value::Null);
        row.insert("note".into(), json!(note));
        row.insert("ended_at".into(), Value::Null);
        row.insert("source".into(), json!(source_json(acc, c, &note)));
        row.insert("created_at".into(), json!(now_s));
        row.insert("updated_at".into(), json!(state.hlc.now()));
        row.insert("deleted_at".into(), Value::Null);
        row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
        out.event.push(row);
    }
    out
}

/// Reads the new commits of a link's account and adds them to its tracker.
async fn read(state: &AppState, acc: &Link, started: DateTime<Utc>) -> Result<Stats> {
    if !state
        .db
        .tracker_exists(&acc.user_id, &acc.tracker_id)
        .await?
    {
        anyhow::bail!("le compteur n'existe plus");
    }
    let token = state.secrets()?.open(&acc.secret)?;
    let kind = acc.kind()?;
    let base = remote::instance(kind, &acc.base_url)?;
    let r = Remote {
        http: &state.http,
        kind,
        api: remote::api_root(kind, &base)?,
        token: &token,
    };
    let floor = parse_utc(acc.since.as_deref());
    let from = match parse_utc(acc.resume_at.as_deref()) {
        Some(t) => Some(floor.map_or(t - OVERLAP, |f| f.max(t - OVERLAP))),
        None => floor,
    };
    let emails: HashSet<&str> = acc.emails.iter().map(String::as_str).collect();
    let repos = r.repos(from).await?;
    let mut stats = Stats {
        repos: repos.len() as u32,
        ..Stats::default()
    };
    let mut mine = Vec::new();
    for repo in &repos {
        let commits = r.commits(repo, from).await?;
        mine.extend(commits.into_iter().filter(|c| {
            emails.contains(c.email.as_str()) && floor.is_none_or(|f| c.at.to_utc() >= f)
        }));
    }
    stats.mine = mine.len() as u32;
    let known = state.db.event_ids(&acc.user_id, &acc.tracker_id).await?;
    let changes = plan(state, acc, &mine, &known);
    stats.added = changes.event.len() as u32;
    if !changes.is_empty() {
        // The first reading brings the past: it calls no webhook.
        state
            .db
            .apply_with(&acc.user_id, &changes, acc.last_sync_at.is_some())
            .await?;
    }
    tracing::info!(
        "forge {} read: {} repos, {} commits, {} added in {} ms",
        acc.kind,
        stats.repos,
        stats.mine,
        stats.added,
        (Utc::now() - started).num_milliseconds()
    );
    Ok(stats)
}

/// The `source` of an entry, as JSON.
pub(crate) fn source_of(row: &Row) -> Option<Value> {
    serde_json::from_str(row.get("source")?.as_str()?).ok()
}

impl AppState {
    /// Moves to the trash the live entries whose `source` matches (all the trackers, or one).
    /// No webhook is called. Returns how many went.
    pub async fn trash_sourced(
        &self,
        user_id: &str,
        tracker_id: Option<&str>,
        from: impl Fn(&Value) -> bool,
    ) -> Result<usize> {
        let now_s = iso(Utc::now());
        let mut out = ChangeSet::default();
        for mut row in self.db.sourced_events(user_id, tracker_id).await? {
            if source_of(&row).is_some_and(|s| from(&s)) {
                row.insert("deleted_at".into(), json!(now_s));
                row.insert("updated_at".into(), json!(self.hlc.now()));
                row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                out.event.push(row);
            }
        }
        let n = out.event.len();
        if n > 0 {
            self.db.apply_with(user_id, &out, false).await?;
        }
        Ok(n)
    }
}

/// Reads a link, unless a reading of it is already running.
pub async fn sync(state: &AppState, acc: &Link) -> Result<Option<Stats>> {
    if !state.forges_running.lock().unwrap().insert(acc.id.clone()) {
        return Ok(None);
    }
    let started = Utc::now();
    let result = read(state, acc, started).await;
    state.forges_running.lock().unwrap().remove(&acc.id);
    let (error, stats, resume) = match &result {
        Ok(s) => (None, Some(json!(s)), Some(iso(started))),
        Err(e) => {
            tracing::warn!("forge {} not read: {e:#}", acc.kind);
            (Some(format!("{e:#}")), None, None)
        }
    };
    state
        .db
        .forge_link_synced(&acc.id, error.as_deref(), stats.as_ref(), resume.as_deref())
        .await?;
    result.map(Some)
}

/// Whether a reading of this link is running.
pub fn running(state: &AppState, id: &str) -> bool {
    state.forges_running.lock().unwrap().contains(id)
}

/// Reads every link, forever.
pub async fn run(state: AppState) {
    tokio::time::sleep(Duration::from_secs(90)).await;
    loop {
        match state.db.all_forge_links().await {
            Ok(list) => {
                for a in list {
                    let _ = sync(&state, &a).await;
                }
            }
            Err(e) => tracing::warn!("forges: {e:#}"),
        }
        tokio::time::sleep(INTERVAL).await;
    }
}

fn emails_of(r: &sqlx::any::AnyRow) -> Result<Vec<String>> {
    serde_json::from_str(&r.try_get::<String, _>("emails")?).context("adresses illisibles")
}

fn account_from(r: &sqlx::any::AnyRow) -> Result<ForgeAccount> {
    Ok(ForgeAccount {
        id: r.try_get("id")?,
        kind: r.try_get("kind")?,
        base_url: r.try_get("base_url")?,
        login: r.try_get("login")?,
        emails: emails_of(r)?,
        created_at: r.try_get("created_at")?,
    })
}

fn link_from(r: &sqlx::any::AnyRow) -> Result<Link> {
    Ok(Link {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        tracker_id: r.try_get("tracker_id")?,
        account_id: r.try_get("account_id")?,
        kind: r.try_get("kind")?,
        base_url: r.try_get("base_url")?,
        login: r.try_get("login")?,
        secret: r.try_get("secret")?,
        emails: emails_of(r)?,
        since: r.try_get("since")?,
        resume_at: r.try_get("resume_at")?,
        created_at: r.try_get("created_at")?,
        last_sync_at: r.try_get("last_sync_at")?,
        last_error: r.try_get("last_error")?,
        stats: r
            .try_get::<Option<String>, _>("stats")?
            .and_then(|s| serde_json::from_str(&s).ok()),
    })
}

const ACCOUNT_COLUMNS: &str = "id, kind, base_url, login, emails, created_at";
const LINK_SELECT: &str = "SELECT l.id, l.user_id, l.tracker_id, l.account_id, a.kind, a.base_url, a.login, a.secret, l.emails, l.since, l.resume_at, l.created_at, l.last_sync_at, l.last_error, l.stats FROM forge_link l JOIN forge_account a ON a.id = l.account_id";

pub struct NewAccount<'a> {
    pub kind: Kind,
    pub base_url: &'a str,
    pub login: &'a str,
    pub emails: &'a [String],
}

impl Db {
    /// Adds an account, or gives a new token to the same one (same forge and login).
    pub async fn save_forge_account(
        &self,
        user_id: &str,
        sealed: &str,
        a: &NewAccount<'_>,
    ) -> Result<ForgeAccount> {
        let same = sqlx::query(
            "SELECT id FROM forge_account WHERE user_id = $1 AND kind = $2 AND base_url = $3 AND login = $4",
        )
        .bind(user_id)
        .bind(a.kind.as_str())
        .bind(a.base_url)
        .bind(a.login)
        .fetch_optional(&self.pool)
        .await?;
        let id = match same {
            Some(r) => {
                let id: String = r.try_get("id")?;
                sqlx::query("UPDATE forge_account SET secret = $1, emails = $2 WHERE id = $3")
                    .bind(sealed)
                    .bind(serde_json::to_string(a.emails)?)
                    .bind(&id)
                    .execute(&self.pool)
                    .await?;
                id
            }
            None => {
                let id = uuid::Uuid::now_v7().to_string();
                sqlx::query("INSERT INTO forge_account (id, user_id, kind, base_url, login, secret, emails, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)")
                    .bind(&id)
                    .bind(user_id)
                    .bind(a.kind.as_str())
                    .bind(a.base_url)
                    .bind(a.login)
                    .bind(sealed)
                    .bind(serde_json::to_string(a.emails)?)
                    .bind(now())
                    .execute(&self.pool)
                    .await?;
                id
            }
        };
        self.forge_account(user_id, &id)
            .await?
            .ok_or_else(|| anyhow!("forge account not saved"))
    }

    pub async fn forge_account(&self, user_id: &str, id: &str) -> Result<Option<ForgeAccount>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {ACCOUNT_COLUMNS} FROM forge_account WHERE user_id = $1 AND id = $2"
        )))
        .bind(user_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(account_from)
        .transpose()
    }

    pub async fn forge_accounts_of(&self, user_id: &str) -> Result<Vec<ForgeAccount>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {ACCOUNT_COLUMNS} FROM forge_account WHERE user_id = $1 ORDER BY created_at"
        )))
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(account_from)
        .collect()
    }

    /// Removes an account and every link to it. The entries already added stay.
    pub async fn delete_forge_account(&self, user_id: &str, id: &str) -> Result<bool> {
        sqlx::query("DELETE FROM forge_link WHERE user_id = $1 AND account_id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(
            sqlx::query("DELETE FROM forge_account WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    pub async fn insert_forge_link(
        &self,
        user_id: &str,
        tracker_id: &str,
        account_id: &str,
        emails: &[String],
        since: Option<&str>,
    ) -> Result<Link> {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO forge_link (id, user_id, tracker_id, account_id, emails, since, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)")
            .bind(&id)
            .bind(user_id)
            .bind(tracker_id)
            .bind(account_id)
            .bind(serde_json::to_string(emails)?)
            .bind(since)
            .bind(now())
            .execute(&self.pool)
            .await?;
        self.forge_link(user_id, &id)
            .await?
            .ok_or_else(|| anyhow!("forge link not saved"))
    }

    pub async fn forge_link(&self, user_id: &str, id: &str) -> Result<Option<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "{LINK_SELECT} WHERE l.user_id = $1 AND l.id = $2"
        )))
        .bind(user_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(link_from)
        .transpose()
    }

    pub async fn forge_links_of(&self, user_id: &str) -> Result<Vec<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "{LINK_SELECT} WHERE l.user_id = $1 ORDER BY l.created_at"
        )))
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(link_from)
        .collect()
    }

    pub async fn all_forge_links(&self) -> Result<Vec<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "{LINK_SELECT} ORDER BY l.created_at"
        )))
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(link_from)
        .collect()
    }

    pub async fn set_forge_link_emails(
        &self,
        user_id: &str,
        id: &str,
        emails: &[String],
    ) -> Result<bool> {
        // New addresses may match older commits: the next reading starts over from `since`.
        Ok(sqlx::query(
            "UPDATE forge_link SET emails = $1, resume_at = NULL WHERE user_id = $2 AND id = $3",
        )
        .bind(serde_json::to_string(emails)?)
        .bind(user_id)
        .bind(id)
        .execute(&self.pool)
        .await?
        .rows_affected()
            > 0)
    }

    pub async fn delete_forge_link(&self, user_id: &str, id: &str) -> Result<bool> {
        Ok(
            sqlx::query("DELETE FROM forge_link WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    pub async fn forge_link_synced(
        &self,
        id: &str,
        error: Option<&str>,
        stats: Option<&Value>,
        resume_at: Option<&str>,
    ) -> Result<()> {
        // A failed reading keeps the last good figures and starts again from the same point.
        sqlx::query("UPDATE forge_link SET last_sync_at = $1, last_error = $2, stats = COALESCE($3, stats), resume_at = COALESCE($4, resume_at) WHERE id = $5")
            .bind(now())
            .bind(error)
            .bind(stats.map(Value::to_string))
            .bind(resume_at)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The kind of external data already feeding a tracker, if any: `calendar` or `forge`.
    /// A tracker takes one kind only (several accounts or calendars of it are fine).
    pub async fn source_kind(
        &self,
        user_id: &str,
        tracker_id: &str,
    ) -> Result<Option<&'static str>> {
        for (table, kind) in [("calendar_feed", "calendar"), ("forge_link", "forge")] {
            let found = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT id FROM {table} WHERE user_id = $1 AND tracker_id = $2 LIMIT 1"
            )))
            .bind(user_id)
            .bind(tracker_id)
            .fetch_optional(&self.pool)
            .await?;
            if found.is_some() {
                return Ok(Some(kind));
            }
        }
        Ok(None)
    }

    /// Ids of a tracker's entries, trashed ones included, and of the entries deleted for good.
    /// Live entries that came from outside (a forge or a calendar), of one tracker or of all.
    pub async fn sourced_events(
        &self,
        user_id: &str,
        tracker_id: Option<&str>,
    ) -> Result<Vec<Row>> {
        let mut sql =
            "SELECT * FROM event WHERE user_id = $1 AND source IS NOT NULL AND deleted_at IS NULL"
                .to_string();
        if tracker_id.is_some() {
            sql.push_str(" AND tracker_id = $2");
        }
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
        if let Some(t) = tracker_id {
            q = q.bind(t);
        }
        let rows = q.fetch_all(&self.pool).await?;
        rows.iter().map(|r| crate::db::decode("event", r)).collect()
    }

    pub async fn event_ids(&self, user_id: &str, tracker_id: &str) -> Result<HashSet<String>> {
        let rows = sqlx::query("SELECT id FROM event WHERE user_id = $1 AND tracker_id = $2 UNION SELECT id FROM purge WHERE user_id = $3 AND tbl = 'event'")
            .bind(user_id)
            .bind(tracker_id)
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|r| Ok(r.try_get::<String, _>("id")?))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_ids() {
        let a = event_id("t1", "ABCdef0123");
        assert_eq!(a, event_id("t1", "abcdef0123"));
        assert_ne!(a, event_id("t2", "abcdef0123"));
        assert_eq!(&a[14..15], "8");
    }
}
