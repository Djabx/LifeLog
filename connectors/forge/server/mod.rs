//! Forge accounts (GitHub, GitLab, Forgejo/Gitea), and the tiles they feed: each commit of the
//! user becomes an event.
//!
//! The account is a forge, an instance and a read-only token (everything else comes from
//! `connectors/forge/manifest.json`, see `accounts.rs`). Its one stream, the commits, is ticked
//! into a tile: the link says which author addresses count and from when. The server reads each
//! link every half hour with the read-only token and writes one event per commit through the
//! normal merge, so they reach every device on the next sync. Only commits whose author address
//! is one of the link's count, and only on the default branch of each repository.
//!
//! An event's id comes from the tile and the commit's SHA: reading again never makes
//! duplicates, and a commit pushed to two forges (a mirror) counts once. A commit event put in
//! the trash, or deleted for good, is not brought back.
//!
//! What a link keeps between two readings (`state`): `resume_at` (when the last reading started),
//! `rule` (which commits count: another number reads the history again), `epoch` (a reimport moves to the next one, so what was erased for good can come back), `reset`
//! (a reimport is asked), `erased` (how many commits are remembered as erased), `search_back`
//! (GitHub's commit search reads the history newest first, a few minutes of calls per reading:
//! the date down to which it has read, `null` when it is done; absent for a link read before it existed).

pub mod remote;

use crate::accounts::{Account, Checked, Link, Reader};
use crate::db::{ChangeSet, Row};
use crate::error::coded;
use crate::iso;
use crate::sourced::source_of;
use crate::AppState;
use anyhow::Result;
use chrono::{DateTime, NaiveDate, Offset, TimeZone, Utc};
use remote::{clean_emails, Commit, Kind, Remote};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// The id of the connector in its manifest.
pub const ID: &str = "forge";

/// How often the server reads each linked account.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);

/// How far back a reading looks before the previous one: commits pushed late (a branch
/// merged today with yesterday's dates) are still found. Duplicates are skipped by id.
pub const OVERLAP: chrono::TimeDelta = chrono::TimeDelta::days(2);

/// Which commits count, as a number: a link read under an older rule reads its whole history again
/// (the two days of overlap would never bring the commits the new rule adds). 1: addresses and the
/// forge's login; 2: and the author's name.
const RULE: u32 = 2;

/// Id of the entry made from a commit.
pub fn event_id(tile_id: &str, sha: &str) -> String {
    event_id_at(tile_id, sha, 0)
}

/// [`event_id`] for a source at this epoch: a source that forgets what it once brought
/// moves to the next epoch, so what the user erased for good can be added again.
pub fn event_id_at(tile_id: &str, sha: &str, epoch: i64) -> String {
    let at = if epoch > 0 {
        format!("\n{epoch}")
    } else {
        String::new()
    };
    crate::name_uuid(&format!(
        "lifelog-commit\n{tile_id}\n{}{at}",
        sha.to_lowercase()
    ))
}

/// The parts of an account the readings need.
struct Who {
    kind: Kind,
    base_url: String,
    login: String,
    /// The profile's display name (lowercase); empty for an account added before it was kept.
    name: String,
    /// Addresses the forge knows for the account: what a link counts when it names none.
    emails: Vec<String>,
    token: String,
}

fn text<'a>(m: &'a Map<String, Value>, k: &str) -> &'a str {
    m.get(k).and_then(Value::as_str).unwrap_or("")
}

impl Who {
    fn of(account: &Account, secrets: &Map<String, Value>) -> Result<Who> {
        let s = &account.settings;
        Ok(Who {
            kind: Kind::parse(text(s, "kind"))
                .ok_or_else(|| coded("forge.unknown_kind", "unknown forge"))?,
            base_url: text(s, "instance").to_string(),
            login: text(s, "login").to_string(),
            name: text(s, "name").to_string(),
            emails: s
                .get("emails")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|e| e.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            token: text(secrets, "token").trim().to_string(),
        })
    }
}

/// How much of the past GitHub's commit search has read, newest first.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Back {
    /// Not started (a link read before the search existed, or a fresh one): from the start.
    Unknown,
    /// Read down to this moment; what is older is still to read.
    To(DateTime<Utc>),
    /// All of it.
    Done,
}

/// A period of the commit search: from, until.
type Period = (DateTime<Utc>, DateTime<Utc>);

/// The periods the commit search reads: what is new since the last reading, and the history
/// still to read (newest first, so it ends where it stopped before: `start`).
fn search_plan(
    start: Back,
    from: Option<DateTime<Utc>>,
    origin: DateTime<Utc>,
    now: DateTime<Utc>,
) -> (Option<Period>, Option<Period>) {
    match start {
        Back::Done => (Some((from.unwrap_or(origin), now)), None),
        // A mark at or before the start (its date was moved later) leaves nothing to read.
        Back::To(t) if t <= origin => (Some((from.unwrap_or(origin), now)), None),
        Back::To(t) => (from.map(|f| (f, now)), Some((origin, t))),
        Back::Unknown => (None, Some((origin, now))),
    }
}

/// What a link to a tile asks, from its settings and what it kept.
struct Ask {
    tile_id: String,
    /// Author addresses that count.
    emails: Vec<String>,
    /// Whether they were typed in the link: then only they count, not the account's own login.
    typed: bool,
    since: Option<DateTime<Utc>>,
    epoch: i64,
    resume_at: Option<DateTime<Utc>>,
    /// The counting rule of the last reading (0: before it was kept).
    rule: u32,
    /// How far back GitHub's search has read.
    search_back: Back,
    reset: bool,
    erased: u32,
}

/// The addresses typed in a link's settings (commas, spaces or lines apart).
fn emails_in(raw: &str) -> Vec<String> {
    clean_emails(
        raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace())
            .map(String::from),
    )
}

/// Where the history starts: an RFC 3339 moment, or a day (midnight UTC).
fn since_in(raw: &str) -> Option<DateTime<Utc>> {
    let raw = raw.trim();
    DateTime::parse_from_rfc3339(raw)
        .map(|t| t.to_utc())
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
                .map(|d| d.and_utc())
        })
}

impl Ask {
    fn of(link: &Link, who: &Who) -> Result<Ask> {
        let (emails, typed) = match emails_in(text(&link.settings, "emails")) {
            e if e.is_empty() => (who.emails.clone(), false),
            e => (e, true),
        };
        let since = match text(&link.settings, "since").trim() {
            "" => None,
            s => Some(
                since_in(s)
                    .ok_or_else(|| coded("forge.since_invalid", "invalid start date"))?,
            ),
        };
        let st = &link.state;
        Ok(Ask {
            tile_id: link.tile_id.clone(),
            emails,
            typed,
            since,
            epoch: st.get("epoch").and_then(Value::as_i64).unwrap_or(0),
            resume_at: parse_utc(st.get("resume_at").and_then(Value::as_str)),
            rule: st.get("rule").and_then(Value::as_u64).unwrap_or(0) as u32,
            search_back: match st.get("search_back") {
                Some(Value::Null) => Back::Done,
                Some(v) => parse_utc(v.as_str()).map_or(Back::Unknown, Back::To),
                None => Back::Unknown,
            },
            reset: st.get("reset").and_then(Value::as_bool).unwrap_or(false),
            erased: st.get("erased").and_then(Value::as_u64).unwrap_or(0) as u32,
        })
    }
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    /// Commits of the tile, this reading included.
    pub total: u32,
    /// Links read this time.
    pub links: u32,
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

/// What the event's `source` says: where the commit is, and the note LifeLog wrote.
/// `kind`, `host` and `login` say which account it is, even once the account is gone.
fn source_json(account_id: &str, who: &Who, c: &Commit, note: &str) -> String {
    json!({
        "forge": account_id, "kind": who.kind.as_str(), "host": host_of(&who.base_url), "login": who.login,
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

/// The event of a commit, as freshly read.
fn commit_row(state: &AppState, src: &Src, c: &Commit, id: &str, now_s: &str) -> Row {
    let tile_id = src.tile_id;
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
    row.insert("tile_id".into(), json!(tile_id));
    row.insert("occurred_at".into(), json!(iso(at)));
    row.insert("tz_offset".into(), json!(offset));
    row.insert("measures".into(), Value::Null);
    row.insert("note".into(), json!(note));
    row.insert("ended_at".into(), Value::Null);
    row.insert("source".into(), json!(source_json(src.account_id, src.who, c, &note)));
    row.insert("created_at".into(), json!(now_s));
    row.insert("updated_at".into(), json!(state.hlc.now()));
    row.insert("deleted_at".into(), Value::Null);
    row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
    row
}

/// The commits already there as events (even trashed), by their hash.
fn by_sha(rows: Vec<Row>) -> HashMap<String, Row> {
    rows.into_iter()
        .filter_map(|r| {
            let sha = source_of(&r)?.get("sha")?.as_str()?.to_lowercase();
            Some((sha, r))
        })
        .collect()
}

/// Where a commit goes: this account, this tile, this epoch.
struct Src<'a> {
    who: &'a Who,
    account_id: &'a str,
    tile_id: &'a str,
    epoch: i64,
}

/// The events to add for these commits. The ones already there (even trashed, even brought
/// by another account) are skipped, and so are the ones erased for good. Returns the events
/// and how many commits were skipped for that last reason.
fn plan(
    state: &AppState,
    src: &Src,
    commits: &[Commit],
    existing: &HashMap<String, Row>,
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
        let id = event_id_at(src.tile_id, &sha, src.epoch);
        if purged.contains(&id) {
            erased += 1;
            continue;
        }
        out.event.push(commit_row(state, src, c, &id, &now_s));
    }
    (out, erased)
}

/// What a reimport does with the events already there: each commit read again is put back
/// as freshly imported (restored from the trash, rewritten, added when missing), and the
/// account's events that are no longer among them are erased for good.
/// The link has just moved to a new epoch: what was erased for good before can come back.
fn reset_plan(
    state: &AppState,
    src: &Src,
    commits: &[Commit],
    existing: &HashMap<String, Row>,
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
            let id = event_id_at(src.tile_id, &sha, src.epoch);
            out.event.push(commit_row(state, src, c, &id, &now_s));
            stats.added += 1;
            continue;
        };
        let id = old.get("id").and_then(Value::as_str).unwrap_or_default();
        let mut row = commit_row(state, src, c, id, &now_s);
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
            .is_some_and(|f| f == src.account_id);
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

/// Whether a commit is the account's: made with one of the addresses, or, when none was typed,
/// attributed by the forge to the account's login (an address the forge does not list, such as the
/// one of a local git config, still matches: GitHub links it to the account by itself) or signed
/// with the profile's name (GitLab does not name the account of a commit: whatever the address of
/// the identity, the name is the same). `login` and `name` are empty when addresses were typed:
/// then only they count.
fn counts(c: &remote::Commit, emails: &HashSet<&str>, login: &str, name: &str) -> bool {
    emails.contains(c.email.as_str())
        || (!login.is_empty() && c.login.as_deref().is_some_and(|l| l.eq_ignore_ascii_case(login)))
        || (!name.is_empty() && c.author == name)
}

/// Reads the new commits of one link and adds them to its tile.
/// With `ask.reset`, reads the whole history again and rebuilds the account's events.
async fn read_link(
    state: &AppState,
    account: &Account,
    who: &Who,
    link: &Link,
    ask: &Ask,
) -> Result<Stats> {
    let started = Utc::now();
    let kind = who.kind;
    let base = remote::instance(kind, &who.base_url)?;
    let r = Remote {
        http: &state.http,
        kind,
        api: remote::api_root(kind, &base)?,
        token: &who.token,
        search: remote::SearchBudget::default(),
    };
    let floor = ask.since;
    // Read under another rule: the whole history, quietly (these are not new commits).
    let resume = ask.resume_at.filter(|_| !ask.reset && ask.rule == RULE);
    let since = |resume: Option<DateTime<Utc>>| match resume {
        Some(t) => Some(floor.map_or(t - OVERLAP, |f| f.max(t - OVERLAP))),
        None => floor,
    };
    let from = since(resume);
    // GitHub's search goes by login, which the rule does not change: it keeps its own window.
    let search_from = since(ask.resume_at.filter(|_| !ask.reset));
    let emails: HashSet<&str> = ask.emails.iter().map(String::as_str).collect();
    let repos = r.repos(from).await?;
    let mut stats = Stats {
        repos: repos.len() as u32,
        ..Stats::default()
    };
    let mut mine = Vec::new();
    // What a commit says about its author is all some forges give (GitLab): the account's name
    // counts the commits whatever their address. With addresses typed, only they count.
    let name = match who.name.as_str() {
        "" => r.me().await.map(|m| m.name).unwrap_or_default(),
        n => n.to_string(),
    };
    // With typed addresses, only they count.
    let (who_login, who_name) = if ask.typed {
        ("", "")
    } else {
        (who.login.as_str(), name.as_str())
    };
    // What the diagnostic panel lists: the repositories read (how many of the commits seen are the
    // user's), and the authors whose commits were seen and left out: the way to find an identity
    // whose name or address the rule does not know.
    let mut per_repo: Vec<(String, u32, u32)> = Vec::new();
    let mut left_out: HashMap<(String, String), u32> = HashMap::new();
    for repo in &repos {
        let commits = r.commits(repo, from).await?;
        let (mut seen, mut own) = (0, 0);
        for c in commits {
            if floor.is_some_and(|f| c.at.to_utc() < f) {
                continue;
            }
            seen += 1;
            if counts(&c, &emails, who_login, who_name) {
                own += 1;
                mine.push(c);
            } else {
                *left_out.entry((c.author, c.email)).or_default() += 1;
            }
        }
        per_repo.push((repo.name.clone(), own, seen));
    }
    per_repo.sort_by(|a, b| b.1.cmp(&a.1).then(b.2.cmp(&a.2)).then(a.0.cmp(&b.0)));
    crate::accounts::report(
        "repos",
        per_repo
            .iter()
            .map(|(name, own, seen)| json!({ "label": name, "sub": format!("{own} / {seen}") }))
            .collect(),
    );
    let mut left_out: Vec<_> = left_out.into_iter().collect();
    left_out.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    crate::accounts::report(
        "left_out",
        left_out
            .iter()
            .map(|((name, email), n)| {
                let who = if name.is_empty() { email.clone() } else { format!("{name} <{email}>") };
                json!({ "label": who, "sub": n.to_string() })
            })
            .collect(),
    );
    // Commits to repositories the account is not a member of (GitHub's search sees public ones).
    // A search that fails never fails the reading: the repositories were read. The whole history
    // is read back in steps, a few minutes of calls per reading, newest first (`search_back`).
    let start = if ask.reset { Back::Unknown } else { ask.search_back };
    let mut back = Back::Done;
    if kind == Kind::Github {
        let now = Utc::now() + chrono::TimeDelta::days(1);
        // GitHub started in 2008.
        let origin = floor.unwrap_or_else(|| {
            NaiveDate::from_ymd_opt(2008, 1, 1)
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .expect("a constant")
                .and_utc()
        });
        // What is new since the last reading comes first (it is small); the history still to read,
        // newest first, gets the calls that remain.
        let (recent, past) = search_plan(start, search_from, origin, now);
        let mut known: HashSet<String> = mine.iter().map(|c| c.sha.clone()).collect();
        let login = if ask.typed { "" } else { who.login.as_str() };
        let mut left = r.search.calls;
        // Where the history stands afterwards: a failed search keeps the mark as it was.
        let mut oldest = if past.is_some() { start } else { Back::Done };
        for (is_past, (a, b)) in recent
            .map(|p| (false, p))
            .into_iter()
            .chain(past.map(|p| (true, p)))
        {
            if left == 0 {
                break;
            }
            match r.search_commits(&who.login, a, b, left).await {
                Ok(found) => {
                    left = left.saturating_sub(found.calls);
                    if is_past {
                        oldest = found.back.map_or(Back::Done, Back::To);
                    }
                    for c in found.commits {
                        if counts(&c, &emails, login, who_name)
                            && floor.is_none_or(|f| c.at.to_utc() >= f)
                            && known.insert(c.sha.clone())
                        {
                            mine.push(c);
                        }
                    }
                }
                Err(e) => tracing::warn!("forge commit search failed: {e}"),
            }
            // The search is limited to 30 calls a minute.
            tokio::time::sleep(r.search.pause).await;
        }
        back = oldest;
        // Where GitHub's search stands, for the diagnostic panel.
        crate::accounts::report(
            "history",
            vec![match back {
                Back::To(t) => json!({ "label": t.format("%Y-%m-%d").to_string(), "sub": "←" }),
                _ => json!({ "label": "✓" }),
            }],
        );
    }
    stats.mine = mine.len() as u32;
    // Only a reading of the whole history can tell how many commits are remembered as erased:
    // a short one keeps the last figure.
    let full = ask.reset || resume.is_none();
    let existing = by_sha(
        state
            .db
            .calendar_events(&account.user_id, &ask.tile_id)
            .await?,
    );
    let src = Src {
        who,
        account_id: &account.id,
        tile_id: &ask.tile_id,
        epoch: ask.epoch,
    };
    let changes = if ask.reset {
        let (changes, s) = reset_plan(state, &src, &mine, &existing);
        stats.added = s.added;
        changes
    } else {
        let purged = state.db.purged_event_ids(&account.user_id).await?;
        let (changes, erased) = plan(state, &src, &mine, &existing, &purged);
        stats.added = changes.event.len() as u32;
        stats.erased = if full { erased } else { ask.erased };
        changes
    };
    // A reimport read the whole history again: what it found is what the tile holds.
    stats.total = if ask.reset {
        stats.mine
    } else {
        existing.len() as u32 + stats.added
    };
    // Merged or set otherwise while the forge answered: the reading that follows does it all.
    if !state.db.link_unchanged(link).await? {
        return Ok(Stats::default());
    }
    if !changes.is_empty() {
        // The first reading brings the past: it calls no webhook.
        state
            .db
            .apply_with(&account.user_id, &changes, resume.is_some())
            .await?;
    }
    let mut state_after =
        json!({ "epoch": ask.epoch, "resume_at": iso(started), "erased": stats.erased, "rule": RULE });
    // `null`: nothing left for the search to read (all of it, or a forge without search); left out
    // while it has not started (the search failed, or had no call left).
    match back {
        Back::To(t) => state_after["search_back"] = json!(iso(t)),
        Back::Done => state_after["search_back"] = Value::Null,
        Back::Unknown => {}
    }
    state
        .db
        .save_connector_link_state(link, &state_after)
        .await?;
    tracing::info!(
        "forge {} read: {} repos, {} commits, {} added in {} ms",
        who.kind.as_str(),
        stats.repos,
        stats.mine,
        stats.added,
        (Utc::now() - started).num_milliseconds()
    );
    Ok(stats)
}

/// The forge account, read through the generic accounts layer.
pub struct Forge;

impl Reader for Forge {
    const ID: &'static str = ID;
    // New addresses or a new start may match older commits.
    const RESTART_ON_SETTINGS: bool = true;

    async fn check(
        state: &AppState,
        mut settings: Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<Checked> {
        let kind = Kind::parse(text(&settings, "kind"))
            .ok_or_else(|| coded("forge.unknown_kind", "unknown forge"))?;
        let token = text(secrets, "token").trim();
        if token.is_empty() {
            return Err(coded("forge.token_missing", "token missing"));
        }
        let base = remote::instance(kind, text(&settings, "instance"))?;
        let r = Remote {
            http: &state.http,
            kind,
            api: remote::api_root(kind, &base)?,
            token,
            search: remote::SearchBudget::default(),
        };
        let me = r.me().await?;
        // A token that sees nothing is refused here, not at the first reading.
        r.repos(None).await?;
        settings.insert("kind".into(), json!(kind.as_str()));
        settings.insert(
            "instance".into(),
            json!(base.as_str().trim_end_matches('/')),
        );
        settings.insert("login".into(), json!(me.login));
        settings.insert("name".into(), json!(me.name));
        settings.insert("emails".into(), json!(me.emails));
        Ok(Checked {
            name: format!("{} · {}", kind.label(), me.login),
            settings,
        })
    }

    fn same_account(before: &Account, now: &Checked) -> bool {
        text(&before.settings, "login").eq_ignore_ascii_case(text(&now.settings, "login"))
    }

    /// One account at a time on each instance.
    fn lane(account: &Account) -> String {
        crate::net::host_of(text(&account.settings, "instance"))
    }

    fn check_link(account: &Account, settings: &Map<String, Value>) -> Result<()> {
        let since = text(settings, "since").trim();
        if !since.is_empty() && since_in(since).is_none() {
            return Err(coded("forge.since_invalid", "invalid start date"));
        }
        let typed = text(settings, "emails");
        let known = account
            .settings
            .get("emails")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
        if emails_in(typed).is_empty() && (!typed.trim().is_empty() || !known) {
            return Err(coded(
                "forge.emails_missing",
                "no e-mail address: enter the ones your commits use",
            ));
        }
        Ok(())
    }

    async fn read(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
        links: &[Link],
    ) -> Result<Value> {
        let who = Who::of(account, secrets)?;
        let mut total = Stats::default();
        let mut failure = None;
        for link in links {
            if !state.db.tile_exists(&account.user_id, &link.tile_id).await? {
                continue;
            }
            let ask = match Ask::of(link, &who) {
                Ok(a) => a,
                Err(e) => {
                    failure.get_or_insert(e);
                    continue;
                }
            };
            match read_link(state, account, &who, link, &ask).await {
                Ok(s) => {
                    total.links += 1;
                    total.repos += s.repos;
                    total.mine += s.mine;
                    total.total += s.total;
                    total.added += s.added;
                    total.erased += s.erased;
                }
                Err(e) => {
                    tracing::warn!("forge {} not read: {e:#}", who.kind.as_str());
                    failure.get_or_insert(e);
                }
            }
        }
        match failure {
            Some(e) => Err(e),
            None => Ok(json!(total)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn commit(email: &str, login: Option<&str>) -> remote::Commit {
        remote::Commit {
            sha: "a".into(),
            repo: "alex/app".into(),
            title: "t".into(),
            email: email.into(),
            author: String::new(),
            login: login.map(String::from),
            at: DateTime::parse_from_rfc3339("2026-11-30T08:00:00Z").unwrap(),
            url: None,
        }
    }

    #[test]
    fn a_commit_counts_by_address_or_by_the_forges_login() {
        let mine: HashSet<&str> = ["alex@example.org"].into();
        assert!(counts(&commit("alex@example.org", None), &mine, "", ""));
        // Another address of the account, which the token cannot list: the forge says it is theirs.
        assert!(counts(&commit("local@laptop.lan", Some("Alex")), &mine, "alex", ""));
        assert!(!counts(&commit("local@laptop.lan", Some("bob")), &mine, "alex", ""));
        // Addresses typed in the link: only them.
        assert!(!counts(&commit("local@laptop.lan", Some("alex")), &mine, "", ""));
        // GitLab does not tell: only addresses.
        assert!(!counts(&commit("local@laptop.lan", None), &mine, "alex", ""));
        // GitLab names no account: the author's name, which is the profile's whatever the address.
        let mut named = commit("local@laptop.lan", None);
        named.author = "alex dupont".into();
        assert!(counts(&named, &mine, "", "alex dupont"));
        assert!(!counts(&named, &mine, "", "bob"));
        assert!(!counts(&named, &mine, "", ""), "no name known: nothing matches");
    }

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

    #[test]
    fn typed_addresses_and_dates() {
        assert_eq!(
            emails_in(" A@b.c, a@b.c;x\nD@e.f nope"),
            ["a@b.c", "d@e.f"]
        );
        assert!(since_in("2026-11-01").is_some());
        assert!(since_in("2026-11-01T00:00:00+01:00").is_some());
        assert!(since_in("yesterday").is_none());
    }

    #[test]
    fn the_search_reads_what_is_new_and_the_history_still_to_read() {
        let day = |d: u32| Utc.with_ymd_and_hms(2026, 12, d, 0, 0, 0).unwrap();
        let (origin, now) = (day(1), day(20));
        // Nothing read yet (a link from before the search, a fresh one, a reimport): all of it.
        assert_eq!(
            search_plan(Back::Unknown, Some(day(18)), origin, now),
            (None, Some((origin, now)))
        );
        // All read: only what is new.
        assert_eq!(
            search_plan(Back::Done, Some(day(18)), origin, now),
            (Some((day(18), now)), None)
        );
        // Read down to day 10: what is new, and what is older than day 10.
        assert_eq!(
            search_plan(Back::To(day(10)), Some(day(18)), origin, now),
            (Some((day(18), now)), Some((origin, day(10))))
        );
        // The new part is searched even when the last reading started before the mark.
        assert_eq!(
            search_plan(Back::To(day(10)), Some(day(5)), origin, now),
            (Some((day(5), now)), Some((origin, day(10))))
        );
        // A start date moved later than the mark: nothing left to read.
        assert_eq!(
            search_plan(Back::To(day(1)), Some(day(18)), origin, now),
            (Some((day(18), now)), None)
        );
    }
}
