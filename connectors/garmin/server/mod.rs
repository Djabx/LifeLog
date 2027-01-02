//! Garmin Connect, read with the official Personal API (`personal.connectapi.garmin.com`): the
//! account is a personal key that its owner makes in Garmin Connect (everything else comes from
//! `connectors/garmin/manifest.json`, see `accounts.rs`).
//!
//! Each link of the account to a tile brings one kind of activity (runs, rides…, `what` in its
//! settings): one event per activity, with the distance, duration, elevation gain, calories and
//! heart rate that the tile has fields for (found by their unit). The first reading takes the
//! whole history from the list of activities, the next ones only the last days.
//!
//! The file each activity was recorded in is fetched afterwards, a few at a time (newest first),
//! and attached to the event when it holds a route; what is left waits in the link's `state`.
//!
//! The nights, steps, weight and resting heart rate are streams of the same account (`health.rs`).
//!
//! Reading again never makes duplicates (ids come from the tile and the activity), and events in
//! the trash or erased for good stay out. An outing that another source brought to the same tile
//! is linked as the same fact (`dedupe.rs`).

mod health;

use crate::accounts::{Account, Checked, Link, Reader};
use crate::connector::{self, event_row, EventInput, Known, NewEvent};
use crate::db::{ChangeSet, Db};
use crate::error::{coded, Coded};
use crate::traces::{self, Attached};
use crate::units;
use crate::AppState;
use anyhow::Result;
use chrono::{Days, NaiveDateTime, Utc};
use reqwest::StatusCode;
use serde_json::{json, Map, Value};
use sqlx::Row as _;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::time::Duration;

pub const ID: &str = "garmin";
const API: &str = "https://personal.connectapi.garmin.com";
/// Activities asked for at once.
const PAGE: usize = 100;
/// More pages than this is a service that repeats itself, not a history.
const MAX_PAGES: usize = 1000;
/// A watch may send an activity days after it was recorded: how far back each reading looks.
const OVERLAP_DAYS: u64 = 14;
/// Files fetched in one reading.
const TRACES_PER_READING: usize = 200;
/// Files fetched between two saves of what is left.
const SAVE_EVERY: usize = 10;
/// How many readings try a file that fails before it is left out.
const MAX_TRIES: u64 = 5;
/// This many failures in a row are Garmin being down, not broken files.
const MAX_FAILURES: usize = 3;
/// Garmin is asked politely.
const PAUSE: Duration = Duration::from_millis(200);

/// Id of the event made from an activity, same recipe as in the manifest.
pub fn event_id(tile_id: &str, uid: &str) -> String {
    crate::name_uuid(&format!("lifelog-garmin\n{tile_id}\n{uid}"))
}

/// The id of an activity's event in a tile: the one it already has there, if any.
fn known_id(known: &Known, tile_id: &str, activity: u64) -> String {
    let uid = activity.to_string();
    known.id_of(ID, &uid, event_id(tile_id, &uid))
}

pub struct Garmin;

/// What is kept of an activity of the list.
#[derive(Debug, Clone, PartialEq)]
struct Activity {
    id: u64,
    name: String,
    /// Garmin's own type (`trail_running`).
    kind: String,
    start_ms: i64,
    /// Minutes between the local time and UTC, when Garmin gives both.
    offset: Option<i64>,
    metres: Option<f64>,
    seconds: Option<f64>,
    /// Pauses included.
    elapsed: Option<f64>,
    ascent: Option<f64>,
    calories: Option<f64>,
    heart_rate: Option<f64>,
    /// Garmin says there is no route.
    no_route: bool,
}

fn moment(v: &Value) -> Option<i64> {
    NaiveDateTime::parse_from_str(v.as_str()?, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|d| d.and_utc().timestamp_millis())
}

fn activity(v: &Value) -> Option<Activity> {
    let positive = |k: &str| v[k].as_f64().filter(|n| *n > 0.0);
    let utc = moment(&v["startTimeGMT"]);
    Some(Activity {
        id: v["activityId"].as_u64()?,
        name: v["activityName"].as_str().unwrap_or("").trim().to_string(),
        kind: v["activityType"]["typeKey"]
            .as_str()
            .unwrap_or("other")
            .to_string(),
        start_ms: utc.or_else(|| v["beginTimestamp"].as_i64())?,
        offset: moment(&v["startTimeLocal"])
            .zip(utc)
            .map(|(local, utc)| (local - utc) / 60_000)
            .filter(|m| m.abs() <= 14 * 60),
        metres: positive("distance"),
        seconds: positive("duration"),
        elapsed: positive("elapsedDuration"),
        ascent: v["elevationGain"].as_f64(),
        calories: positive("calories"),
        heart_rate: positive("averageHR"),
        no_route: v["hasPolyline"] == json!(false),
    })
}

/// The kinds of activity that have a stream of their own; anything else is `other`.
const KINDS: [&str; 8] = [
    "running",
    "cycling",
    "walking",
    "hiking",
    "swimming",
    "fitness_equipment",
    "winter_sports",
    "water_sports",
];

/// The stream an activity belongs to: its type, or the nearest ancestor of it, that has one.
/// `parents` is Garmin's own list of types.
fn stream_of(kind: &str, parents: &HashMap<String, String>) -> &'static str {
    let mut at = kind;
    // Types are two levels deep; the bound only guards against a list that loops.
    for _ in 0..5 {
        if let Some(k) = KINDS.iter().find(|k| **k == at) {
            return k;
        }
        match parents.get(at) {
            Some(p) => at = p,
            None => break,
        }
    }
    "other"
}

fn round(v: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (v * k).round() / k
}

/// The values of an activity for the fields of a tile (`units`, in their order), each value going
/// to the first field in a unit of its own. A field in metres is the distance of a swim, or of a
/// tile whose distance has no field in kilometres but that has a second one in metres. A lone field
/// in metres could be either one: it stays empty rather than wrong.
fn measures(a: &Activity, swim: bool, units: &[String]) -> Vec<Option<f64>> {
    let mut out = vec![None; units.len()];
    let mut used = vec![false; units.len()];
    // `from`: the unit of the value; `taken`: the units of the fields it can go to, with the
    // decimals kept.
    let mut put = |v: Option<f64>, from: &str, taken: &[(&str, i32)]| -> bool {
        for (i, u) in units.iter().enumerate() {
            let found = taken.iter().find(|(unit, _)| units::same(unit, u));
            let Some((digits, k)) = found.and_then(|(_, d)| Some((*d, units::factor(from, u)?)))
            else {
                continue;
            };
            if !used[i] {
                used[i] = true;
                out[i] = v.map(|v| round(v * k, digits));
                return true;
            }
        }
        false
    };
    let in_metres = units.iter().filter(|u| units::same(u, "m")).count();
    let mut long = put(a.metres, "m", &[("km", 2), ("[mi_i]", 2)]);
    if !long && (swim || in_metres > 1) {
        long = put(a.metres, "m", &[("m", 0)]);
    }
    if long {
        put(a.ascent, "m", &[("m", 0)]);
    }
    put(a.seconds, "s", &[("min", 1), ("h", 2), ("s", 0)]);
    put(a.calories, "kcal", &[("kcal", 0), ("kJ", 0)]);
    put(a.heart_rate, "/min", &[("/min", 0)]);
    out
}

fn failed(status: StatusCode) -> anyhow::Error {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return coded("garmin.rate_limited", "Garmin asks to slow down");
    }
    if status == StatusCode::UNAUTHORIZED {
        return coded("garmin.bad_key", "Garmin refused the key");
    }
    Coded::new("garmin.http", format!("Garmin answered {status}"))
        .with("status", status.as_u16())
        .into()
}

fn unreachable(e: reqwest::Error) -> anyhow::Error {
    coded(
        "garmin.unreachable",
        format!("Garmin is unreachable: {}", e.without_url()),
    )
}

/// The API with the access token of one reading (it lasts a day, far more than a reading).
struct Api<'a> {
    state: &'a AppState,
    token: String,
}

fn address(state: &AppState, path: &str) -> String {
    let base = state.config.connector_setting(ID, "api").unwrap_or(API);
    format!("{}/{path}", base.trim_end_matches('/'))
}

impl<'a> Api<'a> {
    /// Exchanges the key for an access token.
    async fn open(state: &'a AppState, secrets: &Map<String, Value>) -> Result<Api<'a>> {
        let key = secrets.get("key").and_then(Value::as_str).unwrap_or("");
        // A key pasted with a line break or an accent cannot even be sent.
        let header = reqwest::header::HeaderValue::from_str(&format!("ApiKey {key}"))
            .map_err(|_| coded("garmin.bad_key", "not a key"))?;
        let res = state
            .http
            .post(address(
                state,
                "personalapitoken-service/personal-api/personal-api-key/token",
            ))
            .header(reqwest::header::AUTHORIZATION, header)
            .header(reqwest::header::CONTENT_LENGTH, 0)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(unreachable)?;
        let status = res.status();
        // Only the key is asked about here, so any refusal is about the key.
        if [StatusCode::BAD_REQUEST, StatusCode::FORBIDDEN].contains(&status) {
            return Err(coded("garmin.bad_key", "Garmin refused the key"));
        }
        if !status.is_success() {
            return Err(failed(status));
        }
        // The answer is the token itself, as plain text.
        let token = res.text().await.map_err(unreachable)?;
        let token = token.trim().trim_matches('"').to_string();
        if token.is_empty() || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(coded("garmin.format", "Garmin gave no access token"));
        }
        Ok(Api { state, token })
    }

    async fn send(&self, path: &str, query: &[(&str, String)]) -> Result<reqwest::Response> {
        let res = self
            .state
            .http
            .get(address(self.state, path))
            .bearer_auth(&self.token)
            .query(query)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(unreachable)?;
        if !res.status().is_success() {
            return Err(failed(res.status()));
        }
        Ok(res)
    }

    async fn json(&self, path: &str, query: &[(&str, String)]) -> Result<Value> {
        let text = self
            .send(path, query)
            .await?
            .text()
            .await
            .map_err(unreachable)?;
        serde_json::from_str(&text)
            .map_err(|_| coded("garmin.format", "Garmin gave something else than JSON"))
    }

    async fn list(&self, path: &str, query: &[(&str, String)]) -> Result<Vec<Value>> {
        match self.json(path, query).await? {
            Value::Array(a) => Ok(a),
            _ => Err(coded("garmin.format", "Garmin gave something else than a list")),
        }
    }

    /// Each type of activity and the type above it.
    async fn parents(&self) -> Result<HashMap<String, String>> {
        let parents: HashMap<_, _> = self
            .list("activity-service/activity/activityTypes/simple", &[])
            .await?
            .iter()
            .filter_map(|t| {
                Some((
                    t["key"].as_str()?.to_string(),
                    t["parent"].as_str()?.to_string(),
                ))
            })
            .collect();
        // Without it every trail run would quietly go to `other`.
        if parents.is_empty() {
            return Err(coded("garmin.format", "Garmin gave no types of activity"));
        }
        Ok(parents)
    }

    /// The activities since a day (`None`: all of them), newest first.
    async fn activities(&self, since: Option<&str>) -> Result<Vec<Activity>> {
        let (mut out, mut seen, mut start) = (Vec::new(), HashSet::new(), 0);
        for _ in 0..MAX_PAGES {
            let mut query = vec![("start", start.to_string()), ("limit", PAGE.to_string())];
            if let Some(day) = since {
                query.push(("startDate", day.to_string()));
            }
            let page = self
                .list("activitylist-service/activities/search/activities", &query)
                .await?;
            // An empty page is the end: Garmin may give fewer than asked for before that.
            if page.is_empty() {
                break;
            }
            start += page.len();
            out.extend(
                page.iter()
                    .filter_map(activity)
                    .filter(|a| seen.insert(a.id)),
            );
            tokio::time::sleep(PAUSE).await;
        }
        Ok(out)
    }

    /// One list for all the links, from the day the one that is most behind needs, with the types.
    async fn recent(
        &self,
        links: impl Iterator<Item = &Link>,
        today: chrono::NaiveDate,
    ) -> Result<(Vec<Activity>, HashMap<String, String>)> {
        let parents = self.parents().await?;
        let mut since = Some(today);
        for link in links {
            let day = overlap_start(link).filter(|_| !wants_all(link));
            since = since.zip(day).map(|(a, b)| a.min(b));
        }
        let since = since.map(|d| d.to_string());
        Ok((self.activities(since.as_deref()).await?, parents))
    }

    /// The file an activity was recorded in (`None`: there is none, or not one with a route).
    async fn trace(&self, id: u64) -> Result<Option<(Vec<u8>, traces::Format)>> {
        let sent = self
            .send(&format!("download-service/files/activity/{id}"), &[])
            .await;
        let mut res = match sent {
            Ok(r) => r,
            // Typed by hand in Garmin Connect, or deleted since.
            Err(e) if status_of(&e).is_some_and(|s| [404, 410].contains(&s)) => return Ok(None),
            Err(e) => return Err(e),
        };
        let mut zip = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(unreachable)? {
            if (zip.len() + chunk.len()) as u64 > traces::MAX_INFLATED {
                return Ok(None);
            }
            zip.extend_from_slice(&chunk);
        }
        Ok(tokio::task::spawn_blocking(move || unpack(zip)).await?)
    }
}

fn status_of(e: &anyhow::Error) -> Option<u64> {
    e.downcast_ref::<Coded>()
        .filter(|c| c.code == "garmin.http")
        .and_then(|c| c.args.get("status"))
        .and_then(Value::as_u64)
}

/// Whether a failure is about the account, not about what was asked for.
fn is_general(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Coded>()
        .is_some_and(|c| ["garmin.rate_limited", "garmin.bad_key"].contains(&c.code))
}

/// The trace in the zip Garmin answers with (one file, in the format it was recorded in).
fn unpack(zip: Vec<u8>) -> Option<(Vec<u8>, traces::Format)> {
    let mut archive = zip::ZipArchive::new(Cursor::new(zip)).ok()?;
    for i in 0..archive.len().min(10) {
        let Ok(file) = archive.by_index(i) else {
            continue;
        };
        let mut raw = Vec::new();
        let limit = traces::MAX_INFLATED;
        if file.take(limit + 1).read_to_end(&mut raw).is_err() || raw.len() as u64 > limit {
            continue;
        }
        if let Ok((data, trace)) = traces::read(&raw) {
            return Some((data, trace.format));
        }
    }
    None
}

fn what(link: &Link) -> &str {
    link.settings
        .get("what")
        .and_then(Value::as_str)
        .unwrap_or("running")
}

/// The files a link still waits for: the activity, and how many times it failed.
type Waiting = Vec<(u64, u64)>;

fn waiting(state: &Value) -> Waiting {
    state["traces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| Some((p[0].as_u64()?, p[1].as_u64()?)))
        .collect()
}

/// What a link gives once its events are written.
struct Written {
    added: u32,
    erased: u32,
    waiting: Waiting,
}

/// Whether the person asked to read the whole history of a link again (`reimport_link`), and that
/// is not over (a health stream then keeps in `reset` how far it went).
fn wants_all(link: &Link) -> bool {
    link.state["reset"] == json!(true) || link.state["reset"].is_object()
}

/// The first day that an ordinary reading of a link looks at again (`None`: it was never read).
fn overlap_start(link: &Link) -> Option<chrono::NaiveDate> {
    let since: chrono::NaiveDate = link.state["since"].as_str()?.parse().ok()?;
    since.checked_sub_days(Days::new(OVERLAP_DAYS))
}

/// Writes the activities of a link's kind to its tile.
async fn write(
    state: &AppState,
    account: &Account,
    link: &Link,
    mine: &[&Activity],
) -> Result<Written> {
    let user = &account.user_id;
    let done = link.state["done"] == json!(true);
    let (fields, units): (Vec<String>, Vec<String>) = state
        .db
        .tile_field_units(user, &link.tile_id)
        .await?
        .into_iter()
        .unzip();
    let periods = state.db.garmin_periods(user, &link.tile_id).await?;
    let before = state.db.known_events(user, &link.tile_id).await?;
    // An older activity that is not there any more was deleted, maybe before a merge, which leaves
    // no sign in this tile. The list may hold it all the same, when a link wants the whole history.
    // A day of margin: Garmin's days are those of the place.
    let from = overlap_start(link)
        .filter(|_| done)
        .and_then(|d| (d - Days::new(1)).and_hms_opt(0, 0, 0))
        .map(|d| d.and_utc().timestamp_millis());
    let mine: Vec<&Activity> = mine
        .iter()
        .copied()
        .filter(|a| {
            from.is_none_or(|from| a.start_ms >= from)
                || before.contains(&known_id(&before, &link.tile_id, a.id))
        })
        .collect();
    let entries: Vec<NewEvent> = mine
        .iter()
        .map(|a| {
            let uid = a.id.to_string();
            let id = known_id(&before, &link.tile_id, a.id);
            let source = json!({ "garmin": a.kind, "uid": uid });
            let mut row = event_row(
                state,
                &EventInput {
                    tile: &link.tile_id,
                    id: &id,
                    at_ms: a.start_ms,
                    fields: &fields,
                    measures: &measures(a, what(link) == "swimming", &units),
                    note: &a.name,
                    source: &source,
                },
            );
            // Garmin knows where the outing was, the server only knows its own time zone.
            if let Some(offset) = a.offset {
                row.insert("tz_offset".into(), json!(offset));
            }
            let end = a
                .elapsed
                .or(a.seconds)
                .and_then(|s| chrono::DateTime::from_timestamp_millis(a.start_ms + (s * 1000.0) as i64));
            if let Some(end) = end.filter(|_| periods) {
                row.insert("ended_at".into(), json!(crate::iso(end)));
            }
            NewEvent { id, row }
        })
        .collect();
    // What to fetch is noted before the events are written: a reading cut short after that would
    // otherwise take them for known ones and never ask for their files. A first reading (or a new
    // one of everything) asks for the file of every event; after that, only of the new ones: a
    // file the person removed does not come back.
    let mut queue: Waiting = vec![];
    if link.settings.get("traces") != Some(&json!(false)) {
        let queued = waiting(&link.state);
        let known: HashSet<u64> = queued.iter().map(|(id, _)| *id).collect();
        queue = mine
            .iter()
            .filter(|a| !a.no_route && !known.contains(&a.id))
            .filter(|a| !done || !before.contains(&known_id(&before, &link.tile_id, a.id)))
            .map(|a| (a.id, 0))
            .collect();
        if done && !queue.is_empty() {
            queue.extend(&queued);
            let mut noted = link.state.clone();
            noted["traces"] = json!(queue);
            state.db.save_connector_link_state(link, &noted).await?;
        } else {
            queue.extend(queued);
        }
    }
    // Merged or set otherwise while Garmin answered: the reading that follows does it all.
    if !state.db.link_unchanged(link).await? {
        return Ok(Written {
            added: 0,
            erased: 0,
            waiting: vec![],
        });
    }
    // The person asked to read the history again: the events already there get what they lack.
    if wants_all(link) {
        let there = entries.iter().filter(|e| before.contains(&e.id));
        connector::complete(state, user, there.map(|e| (e.id.as_str(), &e.row))).await?;
    }
    // The first reading brings the past: only what comes after it calls the tile's webhooks.
    let (added, erased) = connector::append(state, user, &link.tile_id, entries, done).await?;
    if added > 0 {
        // The outing may already be there from Strava, a file or Apple Health. The reading is
        // good even if this fails: the next one that brings something tries again.
        let tiles = [link.tile_id.clone()];
        if let Err(e) = crate::dedupe::merge_duplicates(state, user, Some(&tiles)).await {
            tracing::warn!("garmin: merging duplicates: {e:#}");
        }
    }
    // Events in the trash, erased, or with a file already have nothing to wait for.
    let bare = state.db.garmin_bare_events(user, &link.tile_id).await?;
    queue.retain(|(id, _)| bare.contains(&known_id(&before, &link.tile_id, *id)));
    Ok(Written {
        added,
        erased,
        waiting: queue,
    })
}

fn link_state(today: &str, waiting: &Waiting) -> Value {
    json!({ "done": true, "since": today, "traces": waiting })
}

/// Whether the account's links are still the ones being read. The person may tick another kind
/// change a setting or merge a tile while files are fetched: the reading then ends, for the one they wait for.
async fn unchanged(state: &AppState, account: &Account, links: &[Link]) -> Result<bool> {
    let key = |l: &Link| (l.id.clone(), l.tile_id.clone(), l.settings.clone());
    let now = state.db.connector_links_of(&account.id).await?;
    Ok(now.iter().map(key).eq(links.iter().map(key)))
}

/// Attaches the files that wait, within the limit of one reading. Gives how many were attached,
/// and the failure that stopped it.
async fn attach_traces(
    api: &Api<'_>,
    account: &Account,
    links: &[Link],
    today: &str,
    queues: &mut [(usize, Waiting)],
) -> Result<(u32, Option<anyhow::Error>)> {
    let (state, user) = (api.state, &account.user_id);
    let (mut attached, mut left, mut in_a_row) = (0, TRACES_PER_READING, 0);
    let mut in_error = vec![];
    let mut stop = None;
    for (at, queue) in queues.iter_mut() {
        let link = &links[*at];
        let known = if queue.is_empty() {
            Known::default()
        } else {
            state.db.known_events(user, &link.tile_id).await?
        };
        let batch: Waiting = queue.drain(..queue.len().min(left)).collect();
        left -= batch.len();
        // What failed goes to the end, so that a broken file does not hold the others back.
        let mut again: Waiting = vec![];
        let mut batch = std::collections::VecDeque::from(batch);
        let mut done = 0;
        let mut end = false;
        while let Some((id, tries)) = batch.pop_front() {
            if !unchanged(state, account, links).await? {
                batch.push_front((id, tries));
                end = true;
                break;
            }
            let event = known_id(&known, &link.tile_id, id);
            // It may have been erased, or got a file from another source, since it was queued.
            let bare = state.db.garmin_bare_events(user, &link.tile_id).await?;
            if !bare.contains(&event) {
                continue;
            }
            tokio::time::sleep(PAUSE).await;
            match api.trace(id).await {
                Ok(Some((data, format))) => {
                    in_a_row = 0;
                    let name = format!("{id}.{}", format.as_str());
                    match traces::attach(state, user, &event, &name, format, &data).await? {
                        Attached::Row(row) => {
                            let mut changes = ChangeSet::default();
                            changes.attachment.push(row);
                            state.db.apply_with(user, &changes, false).await?;
                            attached += 1;
                        }
                        // They wait for some room.
                        Attached::Full => {
                            batch.push_front((id, tries));
                            end = true;
                        }
                        Attached::Erased => {}
                    }
                }
                Ok(None) => in_a_row = 0,
                Err(e) => {
                    in_error.push(json!({ "label": id.to_string(), "status": format!("{e}") }));
                    in_a_row += 1;
                    // About the account, not about this file: it does not count as a try.
                    let general = is_general(&e);
                    if general {
                        batch.push_front((id, tries));
                    } else if tries + 1 < MAX_TRIES {
                        again.push((id, tries + 1));
                    }
                    if general || in_a_row >= MAX_FAILURES {
                        stop = Some(e);
                        end = true;
                    }
                }
            }
            if end {
                break;
            }
            done += 1;
            if done % SAVE_EVERY == 0 {
                let rest: Waiting = batch.iter().chain(&*queue).chain(&again).copied().collect();
                let now = link_state(today, &rest);
                state.db.save_connector_link_state(link, &now).await?;
            }
        }
        *queue = batch.iter().chain(&*queue).chain(&again).copied().collect();
        let now = link_state(today, queue);
        state.db.save_connector_link_state(link, &now).await?;
        if end {
            break;
        }
    }
    crate::accounts::report("in_error", in_error);
    Ok((attached, stop))
}

impl Reader for Garmin {
    const ID: &'static str = ID;
    /// Another kind of activity, or traces wanted at last: the whole history is read again.
    const RESTART_ON_SETTINGS: bool = true;

    /// Each key has its own limits: a first reading, long because of the files, holds nobody back.
    fn lane(account: &Account) -> String {
        account.id.clone()
    }

    async fn check(
        state: &AppState,
        settings: Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<Checked> {
        let api = Api::open(state, secrets).await?;
        let me = api
            .json("userprofile-service/userprofile/settings", &[])
            .await?;
        let name = me["displayName"].as_str().unwrap_or("").trim();
        let name = if name.is_empty() { "Garmin" } else { name };
        Ok(Checked {
            name: name.to_string(),
            settings,
        })
    }

    /// The name is all Garmin says about who the key belongs to.
    fn same_account(before: &Account, now: &Checked) -> bool {
        before.name == now.name
    }

    async fn read(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
        links: &[Link],
    ) -> Result<Value> {
        // The key is tried even when nothing is linked: an expired one is said.
        let api = Api::open(state, secrets).await?;
        let (mut live, mut daily) = (vec![], vec![]);
        for (i, link) in links.iter().enumerate() {
            // A tile that was deleted leaves a link with nothing to feed.
            if state
                .db
                .tile_exists(&account.user_id, &link.tile_id)
                .await?
            {
                match health::Kind::of(what(link)) {
                    Some(kind) => daily.push((link, kind)),
                    None => live.push(i),
                }
            }
        }
        let now = Utc::now().date_naive();
        let today = now.to_string();
        let (mut added, mut erased, mut read) = (0, 0, 0);
        let mut queues: Vec<(usize, Waiting)> = vec![];
        let mut failure = None;
        let listed = if live.is_empty() {
            None
        } else {
            // The health streams are read even if the activities cannot be.
            api.recent(live.iter().map(|i| &links[*i]), now)
                .await
                .map_err(|e| failure = Some(e))
                .ok()
        };
        if let Some((all, parents)) = listed {
            read = all.len();
            for i in live {
                let link = &links[i];
                let mine: Vec<&Activity> = all
                    .iter()
                    .filter(|a| stream_of(&a.kind, &parents) == what(link))
                    .collect();
                let w = write(state, account, link, &mine).await?;
                added += w.added;
                erased += w.erased;
                queues.push((i, w.waiting));
            }
            for (i, queue) in &queues {
                let now = link_state(&today, queue);
                state.db.save_connector_link_state(&links[*i], &now).await?;
            }
        }
        // Before the files, which take the longest. One stream that fails does not hold the others
        // back, unless Garmin refuses them all.
        let mut counts = health::Counts::default();
        for (link, kind) in daily {
            if failure.as_ref().is_some_and(is_general) {
                break;
            }
            let read = health::read(&api, account, links, link, kind, &mut counts).await;
            if let Err(e) = read {
                // The one that stops everything is the one to say.
                if failure.is_none() || is_general(&e) {
                    failure = Some(e);
                }
            }
        }
        if failure.as_ref().is_some_and(is_general) {
            queues.clear();
        }
        let (traces, stop) = attach_traces(&api, account, links, &today, &mut queues).await?;
        // What was read is kept; the failure is still said.
        if let Some(e) = failure.or(stop) {
            return Err(e);
        }
        let waiting: usize = queues.iter().map(|(_, q)| q.len()).sum();
        Ok(json!({
            "activities": read, "health": counts.read, "links": links.len(),
            "added": added + counts.added, "erased": erased + counts.erased, "traces": traces, "waiting": waiting,
        }))
    }
}

impl Db {
    /// Whether a tile keeps periods: its events have an end.
    async fn garmin_periods(&self, user_id: &str, tile_id: &str) -> Result<bool> {
        Ok(sqlx::query("SELECT id FROM tile WHERE user_id = $1 AND id = $2 AND span = 1")
            .bind(user_id)
            .bind(tile_id)
            .fetch_optional(&self.pool)
            .await?
            .is_some())
    }

    /// The events of a tile that are not in the trash and have no trace attached.
    async fn garmin_bare_events(&self, user_id: &str, tile_id: &str) -> Result<HashSet<String>> {
        Ok(sqlx::query(
            "SELECT id FROM event WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL \
             AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.user_id = event.user_id \
             AND a.event_id = event.id AND a.kind = 'trace')",
        )
        .bind(user_id)
        .bind(tile_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|r| r.get("id"))
        .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run() -> Activity {
        activity(&json!({
            "activityId": 7, "activityName": " Morning run ", "activityType": { "typeKey": "trail_running" },
            "startTimeGMT": "2026-12-01 07:00:00", "startTimeLocal": "2026-12-01 08:00:00",
            "distance": 10_123.4, "duration": 3_000.0, "elapsedDuration": 3_600.0,
            "elevationGain": 120.4, "calories": 700.0, "averageHR": 151.0, "hasPolyline": true
        }))
        .unwrap()
    }

    fn put(a: &Activity, swim: bool, units: &[&str]) -> Vec<Option<f64>> {
        measures(a, swim, &units.iter().map(|u| u.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn an_activity_is_read_with_its_local_time() {
        let a = run();
        assert_eq!((a.id, a.name.as_str(), a.offset), (7, "Morning run", Some(60)));
        assert_eq!(a.start_ms, 1_796_108_400_000);
        // No name, no type, no local time: the start is enough.
        let bare = activity(&json!({ "activityId": 8, "beginTimestamp": 5 })).unwrap();
        assert_eq!((bare.start_ms, bare.offset, bare.kind.as_str()), (5, None, "other"));
        assert_eq!(activity(&json!({ "activityId": 9 })), None);
    }

    #[test]
    fn values_go_to_the_fields_by_unit() {
        let a = run();
        assert_eq!(
            put(&a, false, &["km", "min", "m"]),
            [Some(10.12), Some(50.0), Some(120.0)]
        );
        // Whatever the order, and only what the tile has.
        assert_eq!(
            put(&a, false, &["bpm", "★", "h", "kcal", "mi"]),
            [Some(151.0), None, Some(0.83), Some(700.0), Some(6.29)]
        );
        // The codes that the unit picker writes, and other ways to say them.
        assert_eq!(
            put(&a, false, &["[mi_i]", "/min", "kJ", "hr"]),
            [Some(6.29), Some(151.0), Some(2929.0), Some(0.83)]
        );
        assert_eq!(put(&a, false, &["KM", " Min "]), [Some(10.12), Some(50.0)]);
        // Metres: the length of a swim, the two of them, or no telling which.
        assert_eq!(put(&a, false, &["m"]), [None]);
        assert_eq!(put(&a, true, &["m", "min"]), [Some(10_123.0), Some(50.0)]);
        assert_eq!(put(&a, false, &["m", "m"]), [Some(10_123.0), Some(120.0)]);
        // A second field in the same unit is the person's own.
        assert_eq!(put(&a, false, &["min", "min"]), [Some(50.0), None]);
    }

    #[test]
    fn a_type_belongs_to_the_stream_above_it() {
        let parents = HashMap::from([
            ("trail_running".to_string(), "running".to_string()),
            ("tennis".to_string(), "racket_sports".to_string()),
            ("a".to_string(), "b".to_string()),
            ("b".to_string(), "a".to_string()),
        ]);
        assert_eq!(stream_of("trail_running", &parents), "running");
        assert_eq!(stream_of("cycling", &parents), "cycling");
        for kind in ["tennis", "new_sport", "a"] {
            assert_eq!(stream_of(kind, &parents), "other", "{kind}");
        }
    }

    #[test]
    fn what_is_not_a_zip_with_a_route_is_no_trace() {
        assert!(unpack(b"not a zip".to_vec()).is_none());
    }
}
