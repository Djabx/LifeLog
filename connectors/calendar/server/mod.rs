//! Calendars linked to a tracker: their events become LifeLog events.
//!
//! The server reads each linked calendar every [`INTERVAL`] (a published link, or a CalDAV
//! account) and writes its events through the normal merge, so they reach every device on
//! the next sync. An event keeps an id derived from the calendar's UID: reading the same
//! calendar again (or importing its `.ics` file in the app) never makes duplicates.
//!
//! What the calendar owns: the date, the end (span trackers), and the note while nobody
//! edited it. Measures and a note written in LifeLog stay. A future event that leaves the
//! calendar, or is cancelled, goes to the trash; a past one stays, since it happened.

pub mod accounts;
pub mod fetch;
pub mod ics;
pub mod routes;
pub mod secret;

use crate::connector::Live;
use crate::db::{now, ChangeSet, Db, Row};
use crate::error::coded;
use crate::iso;
use crate::AppState;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Utc};
use ics::CalEvent;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::Row as _;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// How often the server reads each linked calendar.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);

/// Id of the LifeLog event made from a calendar event. Same recipe in the app
/// (`connectors/calendar/app/ics.ts`), so a file import and a linked calendar meet on the same rows.
pub fn event_id(tracker_id: &str, uid: &str, recurrence: Option<&str>) -> String {
    event_id_at(tracker_id, uid, recurrence, 0)
}

/// [`event_id`] for a feed at this epoch: a feed that forgets what it once brought moves to
/// the next epoch, so what the user erased for good can be added again.
pub fn event_id_at(tracker_id: &str, uid: &str, recurrence: Option<&str>, epoch: i64) -> String {
    let at = if epoch > 0 {
        format!("\n{epoch}")
    } else {
        String::new()
    };
    crate::name_uuid(&format!(
        "lifelog-calendar\n{tracker_id}\n{uid}\n{}{at}",
        recurrence.unwrap_or("")
    ))
}

/// Where to read a calendar. Kept encrypted in `calendar_feed.secret`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    Link {
        url: String,
    },
    Caldav {
        server: String,
        username: String,
        password: String,
        /// URL of the chosen calendar.
        calendar: String,
        #[serde(default)]
        name: Option<String>,
    },
    /// A calendar of a CalDAV account set in the general settings (see [`accounts`]).
    Account {
        account: String,
        /// URL of the chosen calendar.
        calendar: String,
        #[serde(default)]
        name: Option<String>,
    },
}

impl Source {
    fn kind(&self) -> &'static str {
        match self {
            Source::Link { .. } => "link",
            Source::Caldav { .. } | Source::Account { .. } => "caldav",
        }
    }

    /// The CalDAV account the calendar is read with.
    pub fn account_id(&self) -> Option<&str> {
        match self {
            Source::Account { account, .. } => Some(account),
            _ => None,
        }
    }

    /// The source with its account filled in: what can be read.
    pub async fn resolve(&self, state: &AppState, user_id: &str) -> Result<Source> {
        let Source::Account {
            account,
            calendar,
            name,
        } = self
        else {
            return Ok(self.clone());
        };
        let acc = state
            .db
            .caldav_account(user_id, account)
            .await?
            .ok_or_else(|| coded("calendar.account_gone", "compte CalDAV supprimé"))?;
        Ok(Source::Caldav {
            password: state.secrets()?.open(&acc.secret)?,
            server: acc.server,
            username: acc.username,
            calendar: calendar.clone(),
            name: name.clone(),
        })
    }

    /// What the app shows of the source: never the full link nor the password.
    pub fn hint(&self) -> String {
        match self {
            Source::Link { url } => fetch::check_url(url)
                .ok()
                .and_then(|u| u.host_str().map(|h| format!("{h}/…")))
                .unwrap_or_else(|| "…".into()),
            Source::Caldav {
                server, username, ..
            } => {
                let host = fetch::check_url(server)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_string))
                    .unwrap_or_default();
                format!("{username} · {host}")
            }
            Source::Account { .. } => "…".into(),
        }
    }

    /// Downloads the calendar: its name (if it gives one) and its events.
    pub async fn read(
        &self,
        state: &AppState,
        user_id: &str,
    ) -> Result<(Option<String>, Vec<CalEvent>)> {
        let started = std::time::Instant::now();
        let result = match self.resolve(state, user_id).await {
            Ok(s) => s.read_inner(state).await,
            Err(e) => Err(e),
        };
        match &result {
            Ok((_, events)) => tracing::info!(
                "calendar ({}) read: {} events in {} ms",
                self.kind(),
                events.len(),
                started.elapsed().as_millis()
            ),
            Err(e) => tracing::warn!(
                "calendar ({}) not read after {} ms: {e:#}",
                self.kind(),
                started.elapsed().as_millis()
            ),
        }
        result
    }

    async fn read_inner(&self, state: &AppState) -> Result<(Option<String>, Vec<CalEvent>)> {
        let tz = state.config.timezone;
        match self {
            Source::Link { url } => {
                let text = fetch::link(&state.http, url).await?;
                let cal = ics::parse(&text, tz);
                Ok((cal.name, cal.events))
            }
            Source::Caldav {
                server,
                username,
                password,
                calendar,
                name,
            } => {
                let acc = fetch::Account {
                    server,
                    username,
                    password,
                };
                let texts = fetch::events(&state.http, &acc, calendar).await?;
                let events = texts
                    .iter()
                    .flat_map(|t| ics::parse(t, tz).events)
                    .collect();
                Ok((name.clone(), events))
            }
            Source::Account { .. } => Err(coded("calendar.unresolved", "compte CalDAV non résolu")),
        }
    }
}

/// A linked calendar, as the app sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Feed {
    pub id: String,
    pub tracker_id: String,
    pub kind: String,
    pub name: String,
    pub hint: String,
    /// The CalDAV account it is read with.
    pub account_id: Option<String>,
    /// The icon the user gave it, shown on its entries (the calendar one by default).
    pub icon: Option<String>,
    /// What it brings, as the `settings` of the calendar manifest declare (past events, title filter…).
    pub settings: Map<String, Value>,
    pub created_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub stats: Option<Value>,
    #[serde(skip)]
    user_id: String,
    #[serde(skip)]
    secret: String,
    #[serde(skip)]
    epoch: i64,
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    pub upcoming: u32,
    pub past: u32,
    pub added: u32,
    pub updated: u32,
    pub removed: u32,
    /// Events of the calendar that were erased for good, and stay out.
    pub erased: u32,
}

/// The events that a feed keeps: title filter, and past events only if asked.
pub fn select(
    events: Vec<CalEvent>,
    since: Option<DateTime<Utc>>,
    title_filter: Option<&str>,
) -> Vec<CalEvent> {
    let filter = title_filter
        .map(|f| f.trim().to_lowercase())
        .filter(|f| !f.is_empty());
    events
        .into_iter()
        .filter(|e| match &filter {
            Some(f) => e.summary.to_lowercase().contains(f),
            None => true,
        })
        .filter(|e| since.is_none_or(|s| e.start >= s))
        .collect()
}

fn source_json(feed_id: &str, cal: &str, e: &CalEvent) -> String {
    json!({ "feed": feed_id, "cal": cal, "uid": e.uid, "note": e.note() }).to_string()
}

fn source_note(row: &Row) -> Option<String> {
    let src: Value = serde_json::from_str(row.get("source")?.as_str()?).ok()?;
    src.get("note")?.as_str().map(str::to_string)
}

fn source_feed(row: &Row) -> Option<String> {
    let src: Value = serde_json::from_str(row.get("source")?.as_str()?).ok()?;
    src.get("feed")?.as_str().map(str::to_string)
}

/// Rows to write so that the tracker matches the calendar.
#[allow(clippy::too_many_arguments)]
pub async fn plan(
    state: &AppState,
    user_id: &str,
    tracker_id: &str,
    feed_id: &str,
    cal_name: &str,
    events: &[CalEvent],
    now_at: DateTime<Utc>,
    reset: bool,
    epoch: i64,
) -> Result<(ChangeSet, Stats)> {
    let span = state.db.tracker_is_span(user_id, tracker_id).await?;
    let purged = state.db.purged_event_ids(user_id).await?;
    let existing: HashMap<String, Row> = state
        .db
        .calendar_events(user_id, tracker_id)
        .await?
        .into_iter()
        .filter_map(|r| Some((r.get("id")?.as_str()?.to_string(), r)))
        .collect();
    let mut stats = Stats::default();
    let mut out = ChangeSet::default();
    let mut seen = HashSet::new();
    let now_s = iso(now_at);
    for e in events {
        // The entry is the one already there at any epoch, else a new one at this epoch.
        let id = (0..=epoch)
            .rev()
            .map(|n| event_id_at(tracker_id, &e.uid, e.recurrence.as_deref(), n))
            .find(|i| existing.contains_key(i))
            .unwrap_or_else(|| event_id_at(tracker_id, &e.uid, e.recurrence.as_deref(), epoch));
        if !seen.insert(id.clone()) {
            continue;
        }
        let current = existing.get(&id);
        let live = current.filter(|r| r.get("deleted_at").is_none_or(Value::is_null));
        if e.cancelled {
            if let Some(row) = live {
                if e.start > now_at {
                    let mut row = row.clone();
                    row.insert("deleted_at".into(), json!(now_s));
                    row.insert("updated_at".into(), json!(state.hlc.now()));
                    row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                    out.event.push(row);
                    stats.removed += 1;
                }
            }
            continue;
        }
        if e.start > now_at {
            stats.upcoming += 1;
        } else {
            stats.past += 1;
        }
        let note = e.note();
        let ended = if span { e.end.map(iso) } else { None };
        let source = source_json(feed_id, cal_name, e);
        match current {
            // In the trash: the user chose not to count it (a reimport puts it back).
            Some(_) if live.is_none() && !reset => {}
            // Erased for good: it stays out.
            None if purged.contains(&id) => stats.erased += 1,
            None => {
                let mut row = Row::new();
                row.insert("id".into(), json!(id));
                row.insert("tracker_id".into(), json!(tracker_id));
                row.insert("occurred_at".into(), json!(iso(e.start)));
                row.insert("tz_offset".into(), json!(e.tz_offset));
                row.insert("measures".into(), Value::Null);
                row.insert("note".into(), json!(note));
                row.insert("ended_at".into(), json!(ended));
                row.insert("source".into(), json!(source));
                row.insert("created_at".into(), json!(now_s));
                row.insert("updated_at".into(), json!(state.hlc.now()));
                row.insert("deleted_at".into(), Value::Null);
                row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                out.event.push(row);
                stats.added += 1;
            }
            Some(row) => {
                let old_note = row.get("note").and_then(Value::as_str);
                // A note written in LifeLog wins over the calendar's.
                let edited = !reset
                    && old_note.is_some()
                    && old_note.map(str::to_string) != source_note(row);
                let mut next = row.clone();
                next.insert("deleted_at".into(), Value::Null);
                next.insert("occurred_at".into(), json!(iso(e.start)));
                next.insert("tz_offset".into(), json!(e.tz_offset));
                if span {
                    next.insert("ended_at".into(), json!(ended));
                }
                if !edited {
                    next.insert("note".into(), json!(note));
                }
                next.insert("source".into(), json!(source));
                let same = ["occurred_at", "tz_offset", "ended_at", "note", "source"]
                    .iter()
                    .chain(std::iter::once(&"deleted_at"))
                    .all(|k| {
                        let (a, b) = (row.get(*k), next.get(*k));
                        // Dates are compared as instants (the app may write them differently).
                        match (a.and_then(Value::as_str), b.and_then(Value::as_str)) {
                            (Some(x), Some(y)) if *k == "occurred_at" || *k == "ended_at" => {
                                DateTime::parse_from_rfc3339(x).ok()
                                    == DateTime::parse_from_rfc3339(y).ok()
                            }
                            (Some(x), Some(y)) if *k == "source" => {
                                serde_json::from_str::<Value>(x).ok()
                                    == serde_json::from_str::<Value>(y).ok()
                            }
                            _ => a.unwrap_or(&Value::Null) == b.unwrap_or(&Value::Null),
                        }
                    });
                if !same {
                    next.insert("updated_at".into(), json!(state.hlc.now()));
                    next.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                    out.event.push(next);
                    stats.updated += 1;
                }
            }
        }
    }
    // A reimport erases for good the entries of this feed that the calendar no longer has.
    if reset {
        for (id, row) in &existing {
            if !seen.contains(id) && source_feed(row).as_deref() == Some(feed_id) {
                let mut p = Row::new();
                p.insert("id".into(), json!(id));
                p.insert("tbl".into(), json!("event"));
                p.insert("updated_at".into(), json!(state.hlc.now()));
                p.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                out.purge.push(p);
                stats.removed += 1;
            }
        }
    }
    // Future events of this feed that left the calendar.
    for (id, row) in existing.iter().filter(|_| !reset) {
        let future = row
            .get("occurred_at")
            .and_then(Value::as_str)
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .is_some_and(|t| t > now_at);
        let live = row.get("deleted_at").is_none_or(Value::is_null);
        if live && future && !seen.contains(id) && source_feed(row).as_deref() == Some(feed_id) {
            let mut row = row.clone();
            row.insert("deleted_at".into(), json!(now_s));
            row.insert("updated_at".into(), json!(state.hlc.now()));
            row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
            out.event.push(row);
            stats.removed += 1;
        }
    }
    Ok((out, stats))
}

/// Reads a linked calendar and updates its tracker.
pub async fn sync(state: &AppState, feed: &Feed) -> Result<Stats> {
    sync_with(state, feed, false).await
}

/// [`sync`], or with `reset` a reimport: every event is put back as freshly read (the ones
/// in the trash come back, what the user changed is lost) and the feed's entries that the
/// calendar no longer has are erased for good.
pub async fn sync_with(state: &AppState, feed: &Feed, reset: bool) -> Result<Stats> {
    let Some(_guard) = state.engine.guard(ID, &feed.id) else {
        return Err(coded("connector.busy", "une lecture est déjà en cours"));
    };
    let result = async {
        if !state
            .db
            .tracker_exists(&feed.user_id, &feed.tracker_id)
            .await?
        {
            return Err(coded("tracker.gone", "le compteur n'existe plus"));
        }
        let source = state.open_source(&feed.secret)?;
        let (_, events) = source.read(state, &feed.user_id).await?;
        let since = (!feed.include_past())
            .then(|| DateTime::parse_from_rfc3339(&feed.created_at).ok())
            .flatten()
            .map(|t| t.with_timezone(&Utc));
        let events = select(events, since, feed.title_filter());
        let (changes, stats) = plan(
            state,
            &feed.user_id,
            &feed.tracker_id,
            &feed.id,
            &feed.name,
            &events,
            Utc::now(),
            reset,
            feed.epoch,
        )
        .await?;
        if !changes.is_empty() {
            // The first reading brings the calendar's past: it calls no webhook.
            state
                .db
                .apply_with(&feed.user_id, &changes, feed.last_sync_at.is_some())
                .await?;
        }
        Ok(stats)
    }
    .await;
    state.engine.record(ID, &feed.id, result.is_ok());
    let (error, stats) = match &result {
        Ok(s) => (None, Some(json!(s))),
        Err(e) => (Some(crate::error::describe(e)), None),
    };
    state
        .db
        .feed_synced(&feed.id, error.as_deref(), stats.as_ref())
        .await?;
    result
}

/// The id of the connector in its manifest.
pub(crate) const ID: &str = "calendar";

/// Linked calendars, read every [`INTERVAL`] (see `connector::run`).
pub struct Connector;

impl Live for Connector {
    fn id(&self) -> &'static str {
        ID
    }
    fn interval(&self) -> Duration {
        INTERVAL
    }
    fn first_delay(&self) -> Duration {
        Duration::from_secs(60)
    }
    async fn accounts(&self, state: &AppState) -> Result<Vec<String>> {
        Ok(state
            .db
            .all_feeds()
            .await?
            .into_iter()
            .map(|f| f.id)
            .collect())
    }
    async fn owner(&self, state: &AppState, account: &str) -> Result<Option<String>> {
        state.db.owner_of("calendar_feed", account).await
    }
    async fn sync(&self, state: &AppState, account: &str) -> Result<()> {
        let Some(feed) = state.db.feed_by_id(account).await? else {
            return Ok(());
        };
        match sync(state, &feed).await {
            Err(e) if is_busy(&e) => Ok(()),
            Err(e) => {
                tracing::warn!("calendar {account}: {e:#}");
                Err(e)
            }
            Ok(_) => Ok(()),
        }
    }
}

/// Whether the error only says that a reading of the calendar is already running.
fn is_busy(e: &anyhow::Error) -> bool {
    e.downcast_ref::<crate::error::Coded>()
        .is_some_and(|c| c.code == "connector.busy")
}

impl AppState {
    pub(crate) fn secrets(&self) -> Result<&secret::SecretBox> {
        self.secrets.as_ref().ok_or_else(|| {
            coded(
                "secrets.unavailable",
                "clé secrète du serveur indisponible (voir les logs)",
            )
        })
    }

    pub(crate) fn open_source(&self, sealed: &str) -> Result<Source> {
        let plain = self.secrets()?.open(sealed)?;
        serde_json::from_str(&plain).context("secret du calendrier illisible")
    }

    pub fn seal_source(&self, src: &Source) -> Result<String> {
        self.secrets()?.seal(&serde_json::to_string(src)?)
    }
}

impl Feed {
    /// Whether past events come too (yes unless the setting says otherwise).
    pub fn include_past(&self) -> bool {
        self.settings.get("include_past").and_then(Value::as_bool) != Some(false)
    }

    /// Only the events whose title contains this, if set.
    pub fn title_filter(&self) -> Option<&str> {
        self.settings.get("title_filter").and_then(Value::as_str)
    }
}

pub struct NewFeed<'a> {
    pub tracker_id: &'a str,
    pub source: &'a Source,
    /// What the app shows of the source (see [`Source::hint`]).
    pub hint: &'a str,
    pub name: &'a str,
    pub settings: &'a Map<String, Value>,
}

fn feed_from(r: &sqlx::any::AnyRow) -> Result<Feed> {
    Ok(Feed {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        tracker_id: r.try_get("tracker_id")?,
        kind: r.try_get("kind")?,
        name: r.try_get("name")?,
        hint: r.try_get("hint")?,
        account_id: r.try_get("account_id")?,
        icon: r.try_get("icon")?,
        epoch: r.try_get("epoch")?,
        secret: r.try_get("secret")?,
        settings: r
            .try_get::<Option<String>, _>("settings")?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default(),
        created_at: r.try_get("created_at")?,
        last_sync_at: r.try_get("last_sync_at")?,
        last_error: r.try_get("last_error")?,
        stats: r
            .try_get::<Option<String>, _>("stats")?
            .and_then(|s| serde_json::from_str(&s).ok()),
    })
}

const FEED_COLUMNS: &str = "id, user_id, tracker_id, kind, name, hint, account_id, icon, CAST(COALESCE(epoch, 0) AS BIGINT) AS epoch, secret, settings, created_at, last_sync_at, last_error, stats";

impl Db {
    pub async fn insert_feed(&self, user_id: &str, sealed: &str, f: &NewFeed<'_>) -> Result<Feed> {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO calendar_feed (id, user_id, tracker_id, kind, name, hint, secret, settings, created_at, account_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)")
            .bind(&id)
            .bind(user_id)
            .bind(f.tracker_id)
            .bind(f.source.kind())
            .bind(f.name)
            .bind(f.hint)
            .bind(sealed)
            .bind(Value::Object(f.settings.clone()).to_string())
            .bind(now())
            .bind(f.source.account_id())
            .execute(&self.pool)
            .await?;
        self.feed(user_id, &id)
            .await?
            .ok_or_else(|| anyhow!("calendar not saved"))
    }

    pub async fn feed_by_id(&self, id: &str) -> Result<Option<Feed>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {FEED_COLUMNS} FROM calendar_feed WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(feed_from)
        .transpose()
    }

    pub async fn feed(&self, user_id: &str, id: &str) -> Result<Option<Feed>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {FEED_COLUMNS} FROM calendar_feed WHERE user_id = $1 AND id = $2"
        )))
        .bind(user_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(feed_from)
        .transpose()
    }

    pub async fn feeds_of(&self, user_id: &str) -> Result<Vec<Feed>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {FEED_COLUMNS} FROM calendar_feed WHERE user_id = $1 ORDER BY created_at"
        )))
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(feed_from)
        .collect()
    }

    pub async fn all_feeds(&self) -> Result<Vec<Feed>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {FEED_COLUMNS} FROM calendar_feed ORDER BY created_at"
        )))
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(feed_from)
        .collect()
    }

    /// Gives a calendar a name (none keeps the current one) and an icon (none: the default).
    pub async fn set_feed_look(
        &self,
        user_id: &str,
        id: &str,
        name: Option<&str>,
        icon: Option<&str>,
    ) -> Result<bool> {
        Ok(sqlx::query(
            "UPDATE calendar_feed SET name = COALESCE($1, name), icon = $2 WHERE user_id = $3 AND id = $4",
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

    /// Replaces what a calendar brings (see [`crate::manifest::clean_settings`]).
    pub async fn set_feed_settings(
        &self,
        user_id: &str,
        id: &str,
        settings: &Map<String, Value>,
    ) -> Result<bool> {
        Ok(
            sqlx::query("UPDATE calendar_feed SET settings = $1 WHERE user_id = $2 AND id = $3")
                .bind(Value::Object(settings.clone()).to_string())
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    /// Moves a calendar to the next epoch: what it brought and was erased for good can come back.
    pub async fn bump_feed_epoch(&self, user_id: &str, id: &str) -> Result<()> {
        sqlx::query("UPDATE calendar_feed SET epoch = COALESCE(epoch, 0) + 1 WHERE user_id = $1 AND id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn delete_feed(&self, user_id: &str, id: &str) -> Result<bool> {
        Ok(
            sqlx::query("DELETE FROM calendar_feed WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    pub async fn feed_synced(
        &self,
        id: &str,
        error: Option<&str>,
        stats: Option<&Value>,
    ) -> Result<()> {
        // Keep the last good figures when a read fails.
        sqlx::query("UPDATE calendar_feed SET last_sync_at = $1, last_error = $2, stats = COALESCE($3, stats) WHERE id = $4")
            .bind(now())
            .bind(error)
            .bind(stats.map(Value::to_string))
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn tracker_is_span(&self, user_id: &str, tracker_id: &str) -> Result<bool> {
        Ok(sqlx::query(
            "SELECT CAST(span AS BIGINT) AS span FROM tracker WHERE user_id = $1 AND id = $2",
        )
        .bind(user_id)
        .bind(tracker_id)
        .fetch_optional(&self.pool)
        .await?
        .and_then(|r| r.try_get::<Option<i64>, _>("span").ok().flatten())
        .unwrap_or(0)
            != 0)
    }

    /// Events of a tracker that came from a calendar (trashed ones included).
    pub async fn calendar_events(&self, user_id: &str, tracker_id: &str) -> Result<Vec<Row>> {
        let rows = sqlx::query(
            "SELECT * FROM event WHERE user_id = $1 AND tracker_id = $2 AND source IS NOT NULL",
        )
        .bind(user_id)
        .bind(tracker_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|r| crate::db::decode("event", r)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_ids() {
        let a = event_id("t1", "abc@icloud.com", None);
        assert_eq!(a, event_id("t1", "abc@icloud.com", None));
        assert_ne!(a, event_id("t2", "abc@icloud.com", None));
        assert_ne!(a, event_id("t1", "abc@icloud.com", Some("20261212T200000")));
        assert_eq!(&a[14..15], "8");
        // Shared with the app: see connectors/calendar/app/ics.test.ts.
        assert_eq!(a, "84473459-d246-8fea-ba5a-f5fad77b2996");
    }
}
