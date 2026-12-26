//! Calendars: a published `.ics` link, or the calendars of a CalDAV account (iCloud, Nextcloud…).
//! Their events become LifeLog events.
//!
//! The account is a published link (its address is the secret) or a CalDAV login; everything else
//! comes from `connectors/calendar/manifest.json`, see `accounts.rs`. A link of the account to a
//! tile brings one calendar: the only one of a published link, or the one a CalDAV link names
//! (`settings.calendar`, one of the account's streams). The server reads every link every half
//! hour and writes its events through the normal merge, so they reach every device on the next
//! sync. An event keeps an id derived from the calendar's UID: reading the same calendar again
//! (or importing its `.ics` file in the app) never makes duplicates.
//!
//! What the calendar owns: the date, the end (span tiles), and the note while nobody
//! edited it. Measures and a note written in LifeLog stay. A future event that leaves the
//! calendar, or is cancelled, goes to the trash; a past one stays, since it happened.
//!
//! What a link keeps between two readings (`state`): `epoch` (a reimport moves to the next one, so
//! what was erased for good can come back) and `reset` (a reimport is asked).

pub mod fetch;
pub mod ics;

use crate::accounts::{Account, Checked, Discovered, Link, Reader};
use crate::db::{ChangeSet, Db, Row};
use crate::error::coded;
use crate::iso;
use crate::AppState;
use anyhow::Result;
use chrono::{DateTime, Utc};
use ics::CalEvent;
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::Row as _;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// The id of the connector in its manifest.
pub const ID: &str = "calendar";

/// How often the server reads each linked calendar.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);

/// Id of the LifeLog event made from a calendar event. Same recipe in the app
/// (`connectors/calendar/app/ics.ts`), so a file import and a linked calendar meet on the same rows.
pub fn event_id(tile_id: &str, uid: &str, recurrence: Option<&str>) -> String {
    event_id_at(tile_id, uid, recurrence, 0)
}

/// [`event_id`] for a feed at this epoch: a feed that forgets what it once brought moves to
/// the next epoch, so what the user erased for good can be added again.
pub fn event_id_at(tile_id: &str, uid: &str, recurrence: Option<&str>, epoch: i64) -> String {
    let at = if epoch > 0 {
        format!("\n{epoch}")
    } else {
        String::new()
    };
    crate::name_uuid(&format!(
        "lifelog-calendar\n{tile_id}\n{uid}\n{}{at}",
        recurrence.unwrap_or("")
    ))
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    /// Links read this time.
    pub links: u32,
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

fn source_json(account_id: &str, feed_id: &str, cal: &str, e: &CalEvent) -> String {
    json!({ "calendar": account_id, "feed": feed_id, "cal": cal, "uid": e.uid, "note": e.note() }).to_string()
}

fn source_note(row: &Row) -> Option<String> {
    let src: Value = serde_json::from_str(row.get("source")?.as_str()?).ok()?;
    src.get("note")?.as_str().map(str::to_string)
}

fn source_feed(row: &Row) -> Option<String> {
    let src: Value = serde_json::from_str(row.get("source")?.as_str()?).ok()?;
    src.get("feed")?.as_str().map(str::to_string)
}

/// Rows to write so that the tile matches the calendar.
#[allow(clippy::too_many_arguments)]
pub async fn plan(
    state: &AppState,
    user_id: &str,
    tile_id: &str,
    account_id: &str,
    feed_id: &str,
    cal_name: &str,
    events: &[CalEvent],
    now_at: DateTime<Utc>,
    reset: bool,
    epoch: i64,
) -> Result<(ChangeSet, Stats)> {
    let span = state.db.tile_is_span(user_id, tile_id).await?;
    let purged = state.db.purged_event_ids(user_id).await?;
    let existing: HashMap<String, Row> = state
        .db
        .calendar_events(user_id, tile_id)
        .await?
        .into_iter()
        .filter_map(|r| Some((r.get("id")?.as_str()?.to_string(), r)))
        .collect();
    // The ids an event can have in a tile, newest epoch first.
    let ids_in = |tile: &str, e: &CalEvent| -> Vec<String> {
        (0..=epoch)
            .rev()
            .map(|n| event_id_at(tile, &e.uid, e.recurrence.as_deref(), n))
            .collect()
    };
    // Calendar events with an id this tile does not give: they came with a merged tile.
    let own: HashSet<String> = events.iter().flat_map(|e| ids_in(tile_id, e)).collect();
    let moved: HashSet<&String> = existing
        .iter()
        .filter(|(id, row)| !own.contains(*id) && source_feed(row).is_some())
        .map(|(id, _)| id)
        .collect();
    let tiles = if moved.is_empty() {
        vec![]
    } else {
        state.db.all_tile_ids(user_id).await?
    };
    let mut stats = Stats::default();
    let mut out = ChangeSet::default();
    let mut seen = HashSet::new();
    let now_s = iso(now_at);
    for e in events {
        // The entry is the one already there at any epoch, else the one that came with a merged
        // tile (its id is made from that tile), else a new one at this epoch. Two calendars can
        // hold the same event (an invitation): the one this calendar brought goes first.
        let there: Vec<String> = ids_in(tile_id, e)
            .into_iter()
            .filter(|i| existing.contains_key(i))
            .chain(
                tiles
                    .iter()
                    .flat_map(|t| ids_in(t, e))
                    .filter(|i| moved.contains(i)),
            )
            .collect();
        let id = there
            .iter()
            .find(|i| source_feed(&existing[*i]).as_deref() == Some(feed_id))
            .or(there.first())
            .cloned()
            .unwrap_or_else(|| event_id_at(tile_id, &e.uid, e.recurrence.as_deref(), epoch));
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
        let source = source_json(account_id, feed_id, cal_name, e);
        match current {
            // In the trash: the user chose not to count it (a reimport puts it back).
            Some(_) if live.is_none() && !reset => {}
            // Erased for good: it stays out.
            None if purged.contains(&id) => stats.erased += 1,
            None => {
                let mut row = Row::new();
                row.insert("id".into(), json!(id));
                row.insert("tile_id".into(), json!(tile_id));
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


fn text<'a>(m: &'a Map<String, Value>, k: &str) -> &'a str {
    m.get(k).and_then(Value::as_str).unwrap_or("")
}

/// The CalDAV server of iCloud, fixed by the `icloud` choice of the account form.
const ICLOUD_SERVER: &str = "https://caldav.icloud.com/";

/// The `server` field is only shown (and so only kept) for "other CalDAV servers": for iCloud,
/// the server is the one of Apple, whatever the client sent.
fn fix_server(settings: &mut Map<String, Value>) {
    if text(settings, "service") == "icloud" {
        settings.insert("server".into(), json!(ICLOUD_SERVER));
    }
}

/// How an account is read: a published link, or a CalDAV login.
enum Access {
    Link { url: String },
    Caldav { server: String, username: String, password: String },
}

impl Access {
    fn of(account: &Account, secrets: &Map<String, Value>) -> Result<Access> {
        if text(&account.settings, "service") == "link" {
            Ok(Access::Link {
                url: text(secrets, "url").to_string(),
            })
        } else {
            Ok(Access::Caldav {
                server: text(&account.settings, "server").to_string(),
                username: text(&account.settings, "username").to_string(),
                password: text(secrets, "password").to_string(),
            })
        }
    }

    /// The calendar of a link: its name (if it gives one) and its events.
    async fn read(
        &self,
        state: &AppState,
        calendar: &str,
    ) -> Result<(Option<String>, Vec<CalEvent>)> {
        let tz = state.config.timezone;
        match self {
            Access::Link { url } => {
                let cal = ics::parse(&fetch::link(&state.http, url).await?, tz);
                Ok((cal.name, cal.events))
            }
            Access::Caldav {
                server,
                username,
                password,
            } => {
                let acc = fetch::Account {
                    server,
                    username,
                    password,
                };
                let texts = fetch::events(&state.http, &acc, calendar).await?;
                Ok((
                    None,
                    texts
                        .iter()
                        .flat_map(|t| ics::parse(t, tz).events)
                        .collect(),
                ))
            }
        }
    }
}

/// The events that a link keeps: past ones only if asked, and the title filter.
fn kept(link: &Link, events: Vec<CalEvent>) -> Vec<CalEvent> {
    let past = link.settings.get("include_past").and_then(Value::as_bool) != Some(false);
    let since = (!past)
        .then(|| DateTime::parse_from_rfc3339(&link.created_at).ok())
        .flatten()
        .map(|t| t.with_timezone(&Utc));
    select(
        events,
        since,
        link.settings.get("title_filter").and_then(Value::as_str),
    )
}

/// Reads one link and updates its tile.
async fn read_link(
    state: &AppState,
    account: &Account,
    access: &Access,
    link: &Link,
) -> Result<Stats> {
    let epoch = link.state.get("epoch").and_then(Value::as_i64).unwrap_or(0);
    let reset = link.state.get("reset").and_then(Value::as_bool).unwrap_or(false);
    let (own_name, events) = access.read(state, text(&link.settings, "calendar")).await?;
    let name = match text(&link.settings, "name") {
        "" => own_name.unwrap_or_else(|| account.name.clone()),
        n => n.to_string(),
    };
    let (changes, stats) = plan(
        state,
        &account.user_id,
        &link.tile_id,
        &account.id,
        &link.id,
        &name,
        &kept(link, events),
        Utc::now(),
        reset,
        epoch,
    )
    .await?;
    // Merged or set otherwise while the calendar was fetched: the reading that follows does it.
    if !state.db.link_unchanged(link).await? {
        return Ok(Stats::default());
    }
    if !changes.is_empty() {
        // The first reading of a link brings the calendar's past: it calls no webhook.
        state
            .db
            .apply_with(&account.user_id, &changes, link.state.get("epoch").is_some())
            .await?;
    }
    state
        .db
        .save_connector_link_state(link, &json!({ "epoch": epoch }))
        .await?;
    Ok(stats)
}

/// The calendar account, read through the generic accounts layer.
pub struct Calendar;

impl Reader for Calendar {
    const ID: &'static str = ID;

    async fn check(
        state: &AppState,
        mut settings: Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<Checked> {
        if text(&settings, "service") == "link" {
            let url = text(secrets, "url");
            let host = crate::net::check_url(url)?
                .host_str()
                .map(|h| format!("{h}/…"))
                .unwrap_or_else(|| "…".into());
            // A link that is not a calendar is refused here, not at the first reading.
            let cal = ics::parse(&fetch::link(&state.http, url).await?, state.config.timezone);
            return Ok(Checked {
                name: cal.name.unwrap_or(host),
                settings,
            });
        }
        fix_server(&mut settings);
        let acc = fetch::Account {
            server: text(&settings, "server"),
            username: text(&settings, "username"),
            password: text(secrets, "password"),
        };
        let calendars = fetch::list(&state.http, &acc).await?;
        tracing::info!("CalDAV account: {} calendars", calendars.len());
        let host = crate::net::check_url(acc.server)?
            .host_str()
            .map(str::to_string)
            .unwrap_or_default();
        let name = format!("{} · {host}", acc.username);
        settings.remove("service");
        Ok(Checked { name, settings })
    }

    /// One account at a time on each server. The address of a published link is a secret: links share a lane.
    fn lane(account: &Account) -> String {
        crate::net::host_of(text(&account.settings, "server"))
    }

    async fn streams(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
    ) -> Result<Vec<Discovered>> {
        let Access::Caldav {
            server,
            username,
            password,
        } = Access::of(account, secrets)?
        else {
            // A published link is one calendar, which is the account itself.
            let mut settings = Map::new();
            settings.insert("calendar".into(), json!("link"));
            settings.insert("name".into(), json!(account.name));
            return Ok(vec![Discovered {
                key: "link".into(),
                name: account.name.clone(),
                settings,
            }]);
        };
        let acc = fetch::Account {
            server: &server,
            username: &username,
            password: &password,
        };
        Ok(fetch::list(&state.http, &acc)
            .await?
            .into_iter()
            .map(|c| {
                let mut settings = Map::new();
                settings.insert("calendar".into(), json!(c.url));
                settings.insert("name".into(), json!(c.name));
                Discovered {
                    key: c.url,
                    name: c.name,
                    settings,
                }
            })
            .collect())
    }

    fn check_link(account: &Account, settings: &Map<String, Value>) -> Result<()> {
        if text(&account.settings, "service") != "link" && text(settings, "calendar").is_empty() {
            return Err(coded(
                "calendar.pick_one",
                "pick one of the calendars of the account",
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
        let access = Access::of(account, secrets)?;
        let mut total = Stats::default();
        let mut failure = None;
        for link in links {
            if !state.db.tile_exists(&account.user_id, &link.tile_id).await? {
                continue;
            }
            // What the diagnostic panel lists: each calendar read, and the ones that failed.
            let label = match text(&link.settings, "name") {
                "" => account.name.clone(),
                n => n.to_string(),
            };
            match read_link(state, account, &access, link).await {
                Ok(s) => {
                    crate::accounts::report(
                        "feeds",
                        vec![json!({
                            "label": label,
                            "sub": format!("{} past · {} upcoming · +{} ~{} -{}", s.past, s.upcoming, s.added, s.updated, s.removed),
                        })],
                    );
                    total.links += 1;
                    total.upcoming += s.upcoming;
                    total.past += s.past;
                    total.added += s.added;
                    total.updated += s.updated;
                    total.removed += s.removed;
                    total.erased += s.erased;
                }
                Err(e) => {
                    crate::accounts::report(
                        "in_error",
                        vec![json!({ "label": label, "sub": e.to_string() })],
                    );
                    tracing::warn!("calendar not read: {e:#}");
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

impl Db {
    pub async fn tile_is_span(&self, user_id: &str, tile_id: &str) -> Result<bool> {
        Ok(sqlx::query(
            "SELECT CAST(span AS BIGINT) AS span FROM tile WHERE user_id = $1 AND id = $2",
        )
        .bind(user_id)
        .bind(tile_id)
        .fetch_optional(&self.pool)
        .await?
        .and_then(|r| r.try_get::<Option<i64>, _>("span").ok().flatten())
        .unwrap_or(0)
            != 0)
    }

    /// Ids of all the tiles the user has or had: in the trash and erased for good included.
    async fn all_tile_ids(&self, user_id: &str) -> Result<Vec<String>> {
        Ok(sqlx::query(
            "SELECT id FROM tile WHERE user_id = $1 \
             UNION SELECT id FROM purge WHERE user_id = $1 AND tbl = 'tile'",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|r| r.get("id"))
        .collect())
    }

    /// Events of a tile that came from a calendar (trashed ones included).
    pub async fn calendar_events(&self, user_id: &str, tile_id: &str) -> Result<Vec<Row>> {
        let rows = sqlx::query(
            "SELECT * FROM event WHERE user_id = $1 AND tile_id = $2 AND source IS NOT NULL",
        )
        .bind(user_id)
        .bind(tile_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|r| crate::db::decode("event", r)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icloud_accounts_get_the_apple_server() {
        let mut s = json!({ "service": "icloud", "username": "me@gmail.com" });
        let m = s.as_object_mut().unwrap();
        fix_server(m);
        assert_eq!(text(m, "server"), ICLOUD_SERVER);
        assert!(crate::net::check_url(text(m, "server")).is_ok());
        let mut o = json!({ "service": "other", "server": "https://dav.example.org/" });
        let m = o.as_object_mut().unwrap();
        fix_server(m);
        assert_eq!(text(m, "server"), "https://dav.example.org/");
    }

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
