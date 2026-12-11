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

use crate::connector::Live;
use crate::db::{now, ChangeSet, Db, Row};
use crate::error::coded;
use crate::iso;
use crate::AppState;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Offset, TimeZone, Utc};
use remote::{Commit, Kind, Remote};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::Row as _;
use std::collections::HashSet;
use std::time::Duration;

/// How often the server reads each linked account.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);

/// How far back a reading looks before the previous one: commits pushed late (a branch
/// merged today with yesterday's dates) are still found. Duplicates are skipped by id.
pub const OVERLAP: chrono::TimeDelta = chrono::TimeDelta::days(2);

/// Id of the entry made from a commit.
pub fn event_id(tracker_id: &str, sha: &str) -> String {
    event_id_at(tracker_id, sha, 0)
}

/// [`event_id`] for a source at this epoch: a source that forgets what it once brought
/// moves to the next epoch, so what the user erased for good can be added again.
pub fn event_id_at(tracker_id: &str, sha: &str, epoch: i64) -> String {
    let at = if epoch > 0 {
        format!("\n{epoch}")
    } else {
        String::new()
    };
    crate::name_uuid(&format!(
        "lifelog-commit\n{tracker_id}\n{}{at}",
        sha.to_lowercase()
    ))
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
    /// The name the user gave it, shown instead of « GitHub · alex ».
    pub name: Option<String>,
    /// The icon the user gave it, shown on its entries.
    pub icon: Option<String>,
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
    /// Name and icon of the account.
    pub name: Option<String>,
    pub icon: Option<String>,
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
    epoch: i64,
    #[serde(skip)]
    secret: String,
    #[serde(skip)]
    resume_at: Option<String>,
}

impl Link {
    fn kind(&self) -> Result<Kind> {
        Kind::parse(&self.kind).ok_or_else(|| coded("forge.unknown_kind", "forge inconnue"))
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    /// Repositories read this time.
    pub repos: u32,
    /// Commits of the user seen this time.
    pub mine: u32,
    pub added: u32,
    /// Commits of the user that were erased for good, and stay out.
    pub erased: u32,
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

/// The entry of a commit, as freshly read.
fn commit_row(state: &AppState, acc: &Link, c: &Commit, id: &str, now_s: &str) -> Row {
    let tracker_id = acc.tracker_id.as_str();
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
    row
}

/// The commits already there as entries (even trashed), by their hash.
fn by_sha(rows: Vec<Row>) -> std::collections::HashMap<String, Row> {
    rows.into_iter()
        .filter_map(|r| {
            let sha = source_of(&r)?.get("sha")?.as_str()?.to_lowercase();
            Some((sha, r))
        })
        .collect()
}

/// The entries to add for these commits. The ones already there (even trashed, even brought
/// by another account) are skipped, and so are the ones erased for good. Returns the entries
/// and how many commits were skipped for that last reason.
pub fn plan(
    state: &AppState,
    acc: &Link,
    commits: &[Commit],
    existing: &std::collections::HashMap<String, Row>,
    purged: &HashSet<String>,
) -> (ChangeSet, u32) {
    let mut out = ChangeSet::default();
    let mut seen = HashSet::new();
    let mut erased = 0;
    let now_s = iso(Utc::now());
    for c in commits {
        let sha = c.sha.to_lowercase();
        if existing.contains_key(&sha) || !seen.insert(sha.clone()) {
            continue;
        }
        let id = event_id_at(&acc.tracker_id, &sha, acc.epoch);
        if purged.contains(&id) {
            erased += 1;
            continue;
        }
        out.event.push(commit_row(state, acc, c, &id, &now_s));
    }
    (out, erased)
}

/// What a reimport does with the entries already there: each commit read again is put back
/// as freshly imported (restored from the trash, rewritten, added when missing), and the
/// account's entries that are no longer among them are erased for good.
/// The link has just moved to a new epoch: what was erased for good before can come back.
fn reset_plan(
    state: &AppState,
    acc: &Link,
    commits: &[Commit],
    existing: &std::collections::HashMap<String, Row>,
) -> (ChangeSet, Stats) {
    let now_s = iso(Utc::now());
    let mut out = ChangeSet::default();
    let mut stats = Stats::default();
    let mut seen = HashSet::new();
    for c in commits {
        let sha = c.sha.to_lowercase();
        if !seen.insert(sha.clone()) {
            continue;
        }
        let Some(old) = existing.get(&sha) else {
            let id = event_id_at(&acc.tracker_id, &sha, acc.epoch);
            out.event.push(commit_row(state, acc, c, &id, &now_s));
            stats.added += 1;
            continue;
        };
        let id = old.get("id").and_then(Value::as_str).unwrap_or_default();
        let mut row = commit_row(state, acc, c, id, &now_s);
        if let Some(created) = old.get("created_at") {
            row.insert("created_at".into(), created.clone());
        }
        let same = [
            "note",
            "source",
            "tz_offset",
            "measures",
            "deleted_at",
            "ended_at",
        ]
        .iter()
        .all(|k| old.get(*k).unwrap_or(&Value::Null) == row.get(*k).unwrap_or(&Value::Null))
            && parse_utc(old.get("occurred_at").and_then(Value::as_str))
                == parse_utc(row.get("occurred_at").and_then(Value::as_str));
        if !same {
            out.event.push(row);
            stats.added += 1;
        }
    }
    for (sha, row) in existing {
        let ours = source_of(row)
            .and_then(|s| s.get("forge").and_then(Value::as_str).map(str::to_string))
            .is_some_and(|f| f == acc.account_id);
        if let (true, false, Some(id)) = (
            ours,
            seen.contains(sha),
            row.get("id").and_then(Value::as_str),
        ) {
            let mut p = Row::new();
            p.insert("id".into(), json!(id));
            p.insert("tbl".into(), json!("event"));
            p.insert("updated_at".into(), json!(state.hlc.now()));
            p.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
            out.purge.push(p);
        }
    }
    (out, stats)
}

/// Reads the new commits of a link's account and adds them to its tracker.
/// With `reset`, reads the whole history again and rebuilds the account's entries.
async fn read(state: &AppState, acc: &Link, started: DateTime<Utc>, reset: bool) -> Result<Stats> {
    if !state
        .db
        .tracker_exists(&acc.user_id, &acc.tracker_id)
        .await?
    {
        return Err(coded("tracker.gone", "le compteur n'existe plus"));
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
    let from = match parse_utc(acc.resume_at.as_deref()).filter(|_| !reset) {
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
    // Only a reading of the whole history can tell how many commits are remembered as erased:
    // a short one keeps the last figure.
    let full = reset || parse_utc(acc.resume_at.as_deref()).is_none();
    let existing = by_sha(
        state
            .db
            .calendar_events(&acc.user_id, &acc.tracker_id)
            .await?,
    );
    let changes = if reset {
        let (changes, s) = reset_plan(state, acc, &mine, &existing);
        stats.added = s.added;
        changes
    } else {
        let purged = state.db.purged_event_ids(&acc.user_id).await?;
        let (changes, erased) = plan(state, acc, &mine, &existing, &purged);
        stats.added = changes.event.len() as u32;
        stats.erased = if full {
            erased
        } else {
            acc.stats
                .as_ref()
                .and_then(|s| s["erased"].as_u64())
                .unwrap_or(0) as u32
        };
        changes
    };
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
    sync_with(state, acc, false).await
}

/// [`sync`], or with `reset` a reimport (see [`reset_plan`]).
pub async fn sync_with(state: &AppState, acc: &Link, reset: bool) -> Result<Option<Stats>> {
    let Some(_guard) = state.engine.guard(ID, &acc.id) else {
        return Ok(None);
    };
    let started = Utc::now();
    let result = read(state, acc, started, reset).await;
    state.engine.record(ID, &acc.id, result.is_ok());
    let (error, stats, resume) = match &result {
        Ok(s) => (None, Some(json!(s)), Some(iso(started))),
        Err(e) => {
            tracing::warn!("forge {} not read: {e:#}", acc.kind);
            (Some(crate::error::describe(e)), None, None)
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
    state.engine.running(ID, id)
}

/// The id of the connector in its manifest.
pub(crate) const ID: &str = "forge";

/// Forge accounts, read every [`INTERVAL`] (see `connector::run`).
pub struct Connector;

impl Live for Connector {
    fn id(&self) -> &'static str {
        ID
    }
    fn interval(&self) -> Duration {
        INTERVAL
    }
    fn first_delay(&self) -> Duration {
        Duration::from_secs(90)
    }
    async fn accounts(&self, state: &AppState) -> Result<Vec<String>> {
        Ok(state
            .db
            .all_forge_links()
            .await?
            .into_iter()
            .map(|l| l.id)
            .collect())
    }
    async fn owner(&self, state: &AppState, account: &str) -> Result<Option<String>> {
        state.db.owner_of("forge_link", account).await
    }
    async fn sync(&self, state: &AppState, account: &str) -> Result<()> {
        let Some(link) = state.db.forge_link_by_id(account).await? else {
            return Ok(());
        };
        self::sync(state, &link).await.map(|_| ())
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
        name: r.try_get("name")?,
        icon: r.try_get("icon")?,
        created_at: r.try_get("created_at")?,
    })
}

fn link_from(r: &sqlx::any::AnyRow) -> Result<Link> {
    Ok(Link {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        epoch: r.try_get("epoch")?,
        tracker_id: r.try_get("tracker_id")?,
        account_id: r.try_get("account_id")?,
        kind: r.try_get("kind")?,
        base_url: r.try_get("base_url")?,
        login: r.try_get("login")?,
        name: r.try_get("name")?,
        icon: r.try_get("icon")?,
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

const ACCOUNT_COLUMNS: &str = "id, kind, base_url, login, emails, name, icon, created_at";
const LINK_SELECT: &str = "SELECT l.id, l.user_id, l.tracker_id, l.account_id, a.kind, a.base_url, a.login, a.name, a.icon, a.secret, CAST(COALESCE(l.epoch, 0) AS BIGINT) AS epoch, l.emails, l.since, l.resume_at, l.created_at, l.last_sync_at, l.last_error, l.stats FROM forge_link l JOIN forge_account a ON a.id = l.account_id";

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

    /// Gives an account its name and icon (empty or none: back to the default).
    pub async fn set_forge_account_look(
        &self,
        user_id: &str,
        id: &str,
        name: Option<&str>,
        icon: Option<&str>,
    ) -> Result<bool> {
        Ok(sqlx::query(
            "UPDATE forge_account SET name = $1, icon = $2 WHERE user_id = $3 AND id = $4",
        )
        .bind(name)
        .bind(icon)
        .bind(user_id)
        .bind(id)
        .execute(&self.pool)
        .await?
        .rows_affected()
            > 0)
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
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM forge_link WHERE user_id = $1 AND account_id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let gone = sqlx::query("DELETE FROM forge_account WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected()
            > 0;
        tx.commit().await?;
        Ok(gone)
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

    pub async fn forge_link_by_id(&self, id: &str) -> Result<Option<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "{LINK_SELECT} WHERE l.id = $1"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(link_from)
        .transpose()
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

    /// The entries the user erased for good (the ids the server remembers).
    pub async fn purged_event_ids(&self, user_id: &str) -> Result<HashSet<String>> {
        let rows = sqlx::query("SELECT id FROM purge WHERE user_id = $1 AND tbl = 'event'")
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|r| Ok(r.try_get::<String, _>("id")?))
            .collect()
    }

    /// Moves a link to the next epoch: what it brought and was erased for good can come back.
    pub async fn bump_forge_epoch(&self, user_id: &str, id: &str) -> Result<()> {
        sqlx::query(
            "UPDATE forge_link SET epoch = COALESCE(epoch, 0) + 1 WHERE user_id = $1 AND id = $2",
        )
        .bind(user_id)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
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
        // A new epoch is another id, epoch 0 is the original one.
        assert_eq!(a, event_id_at("t1", "abcdef0123", 0));
        assert_ne!(a, event_id_at("t1", "abcdef0123", 1));
        assert_ne!(
            event_id_at("t1", "abcdef0123", 2),
            event_id_at("t1", "abcdef0123", 1)
        );
        assert_eq!(&a[14..15], "8");
    }
}
