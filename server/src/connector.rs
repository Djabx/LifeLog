//! What every live connector shares: who is being read right now, when to read each account
//! again (with a longer wait after failures), and how new entries are written.
//!
//! A live connector (calendars, forges, Lichess…) keeps its own accounts and knows how to read
//! one of them ([`Live`]). It does not run its own loop: [`run`] reads every account of a
//! connector, forever, and a reading of one account never overlaps another of the same account,
//! whether the loop or a user asked for it ([`Engine::guard`]). Its manifest
//! (`connectors/<id>/manifest.json`) says how often.

use crate::db::{ChangeSet, Db, Row};
use crate::AppState;
use anyhow::Result;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sqlx::Row as _;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A connector that reads accounts on a schedule.
pub trait Live: Send + Sync + 'static {
    /// The id in its manifest (`lichess`…).
    fn id(&self) -> &'static str;
    /// How long to wait between two rounds.
    fn interval(&self) -> Duration;
    /// How long to wait after the server starts before the first round.
    fn first_delay(&self) -> Duration;
    /// The id of every account to read.
    fn accounts(&self, state: &AppState) -> impl Future<Output = Result<Vec<String>>> + Send;
    /// The user an account belongs to, so that their reading schedule applies (`None`: the interval of
    /// the connector, whatever the user chose).
    fn owner(
        &self,
        _state: &AppState,
        _account: &str,
    ) -> impl Future<Output = Result<Option<String>>> + Send {
        async { Ok(None) }
    }
    /// What an account shares with others at the service, its host for one: a round reads the accounts
    /// of a lane one after the other, and a few lanes at once. By default all of them share one.
    fn lane(
        &self,
        _state: &AppState,
        _account: &str,
    ) -> impl Future<Output = Result<String>> + Send {
        async { Ok(String::new()) }
    }
    /// Reads one account. It keeps its own status (last reading, error, figures) and returns an
    /// error when the reading failed; `Ok` also when another reading of it was already running.
    fn sync(&self, state: &AppState, account: &str) -> impl Future<Output = Result<()>> + Send;
}

/// The longest wait after failures, in rounds.
const MAX_SKIP: u32 = 7;
/// How many lanes of a connector ([`Live::lane`]) a round reads at once.
const LANES: usize = 4;

#[derive(Default)]
struct Book {
    running: HashSet<String>,
    /// Accounts to read again as soon as their reading in progress ends.
    again: HashSet<String>,
    /// Consecutive failures, and rounds left to skip, per account.
    failing: HashMap<String, (u32, u32)>,
    /// When each account was last read (this run of the server).
    read: HashMap<String, Instant>,
}

/// What the server knows about readings in progress and failing accounts (in memory only).
#[derive(Default)]
pub struct Engine(Mutex<Book>);

/// Held while an account is being read.
pub struct Guard<'a> {
    engine: &'a Engine,
    key: String,
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        let mut book = crate::lock(&self.engine.0);
        book.running.remove(&self.key);
        book.again.remove(&self.key);
    }
}

impl<'a> Guard<'a> {
    /// Ends the reading, or gives the guard back when another one was asked for meanwhile
    /// ([`Engine::ask`]). Both under one lock: a request is never lost between two readings.
    pub fn done(mut self) -> Option<Guard<'a>> {
        {
            let mut book = crate::lock(&self.engine.0);
            if !book.again.remove(&self.key) {
                book.running.remove(&self.key);
                // Released: dropping it must not release the next reader of the account.
                self.key.clear();
                return None;
            }
        }
        Some(self)
    }
}

fn key(kind: &str, id: &str) -> String {
    format!("{kind}:{id}")
}

impl Engine {
    /// Takes the right to read an account, or `None` when it is already being read.
    pub fn guard<'a>(&'a self, kind: &str, id: &str) -> Option<Guard<'a>> {
        let key = key(kind, id);
        let free = crate::lock(&self.0).running.insert(key.clone());
        // Built only when free: a dropped guard gives the account back.
        free.then(|| Guard { engine: self, key })
    }

    /// Asks for a reading. `false`: one is going on, which may not know what just changed; another
    /// follows it.
    pub fn ask(&self, kind: &str, id: &str) -> bool {
        let mut book = crate::lock(&self.0);
        let key = key(kind, id);
        if book.running.contains(&key) {
            book.again.insert(key);
            return false;
        }
        true
    }

    /// Whether an account is being read right now.
    pub fn running(&self, kind: &str, id: &str) -> bool {
        crate::lock(&self.0).running.contains(&key(kind, id))
    }

    /// Notes how a reading ended. A failing account is read less and less often (every round,
    /// then every 2nd, 4th, 8th at most) until a reading works.
    pub fn record(&self, kind: &str, id: &str, ok: bool) {
        let mut book = crate::lock(&self.0);
        book.read.insert(key(kind, id), Instant::now());
        if ok {
            book.failing.remove(&key(kind, id));
        } else {
            let n = book.failing.get(&key(kind, id)).map_or(0, |f| f.0) + 1;
            let skip = ((1u32 << (n - 1).min(3)) - 1).min(MAX_SKIP);
            book.failing.insert(key(kind, id), (n, skip));
        }
    }

    /// Whether an account was read less than `every` ago, a round (`tick`) earlier or later being
    /// the same moment: the schedule of a user who wants fewer readings than the connector makes.
    pub fn read_within(&self, kind: &str, id: &str, every: Duration, tick: Duration) -> bool {
        crate::lock(&self.0)
            .read
            .get(&key(kind, id))
            .is_some_and(|at| at.elapsed() + tick / 2 < every)
    }

    /// Forgets the failures of an account (a user asked for a reading, or removed the account).
    pub fn forget(&self, kind: &str, id: &str) {
        let mut book = crate::lock(&self.0);
        book.failing.remove(&key(kind, id));
        book.read.remove(&key(kind, id));
    }

    /// Whether this round should read the account (and counts the round for a failing one).
    pub fn due(&self, kind: &str, id: &str) -> bool {
        let mut book = crate::lock(&self.0);
        match book.failing.get_mut(&key(kind, id)) {
            Some((_, skip)) if *skip > 0 => {
                *skip -= 1;
                false
            }
            _ => true,
        }
    }
}

/// Up to a tenth of `base` (at most 30 s) more, different every time, so that connectors do not
/// all call out at the same moment.
fn jitter(base: Duration) -> Duration {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    let max = (base / 10).min(Duration::from_secs(30)).as_millis().max(1) as u64;
    base + Duration::from_millis(u64::from(nanos) % max)
}

/// How often its user wants an account read, when they chose (longer than the connector's interval).
async fn every_of<L: Live>(state: &AppState, live: &L, id: &str) -> Option<Duration> {
    let user = live.owner(state, id).await.ok()??;
    let min = state.db.read_every(&user, live.id()).await.ok()??;
    Some(Duration::from_secs(min.max(1) as u64 * 60)).filter(|e| *e > live.interval())
}

/// One round: reads every account that is due, `LANES` lanes at once.
pub async fn round<L: Live>(state: &AppState, live: &L) {
    let ids = match live.accounts(state).await {
        Ok(ids) => ids,
        Err(e) => return tracing::warn!("{}: accounts not listed: {e:#}", live.id()),
    };
    // Lanes keep the order of their first account.
    let mut lanes: Vec<(String, Vec<String>)> = Vec::new();
    for id in ids {
        // An account whose lane is not known waits with the others of the connector.
        let lane = live.lane(state, &id).await.unwrap_or_default();
        match lanes.iter_mut().find(|(l, _)| *l == lane) {
            Some((_, ids)) => ids.push(id),
            None => lanes.push((lane, vec![id])),
        }
    }
    futures_util::stream::iter(lanes)
        .for_each_concurrent(LANES, |(_, ids)| async move {
            for id in ids {
                read_due(state, live, &id).await;
            }
        })
        .await;
}

/// Reads an account, unless it waits after failures or its user wants fewer readings.
async fn read_due<L: Live>(state: &AppState, live: &L, id: &str) {
    if !state.engine.due(live.id(), id) {
        return;
    }
    if let Some(every) = every_of(state, live, id).await {
        if state
            .engine
            .read_within(live.id(), id, every, live.interval())
        {
            return;
        }
    }
    // The connector records its own failures: the round only has to go on.
    let _ = live.sync(state, id).await;
}

/// Reads every account of a connector, forever.
pub async fn run<L: Live>(state: AppState, live: L) {
    tokio::time::sleep(jitter(live.first_delay())).await;
    loop {
        round(&state, &live).await;
        tokio::time::sleep(jitter(live.interval())).await;
    }
}

/// An entry to add: its id, and the whole row.
pub struct NewEvent {
    pub id: String,
    pub row: Row,
}

/// An entry a connector brings, at `at_ms`: `measures` go to the tile's `fields` in their order (a
/// missing one leaves its field empty), `source` is the entry's `event.source`.
pub struct EventInput<'a> {
    pub tile: &'a str,
    pub id: &'a str,
    pub at_ms: i64,
    pub fields: &'a [String],
    pub measures: &'a [Option<f64>],
    pub note: &'a str,
    pub source: &'a Value,
}

/// The row of an [`EventInput`].
pub fn event_row(state: &AppState, e: &EventInput) -> Row {
    use chrono::{Offset, TimeZone};
    let EventInput {
        tile,
        id,
        at_ms,
        fields,
        measures,
        note,
        source,
    } = *e;
    let at = chrono::Utc
        .timestamp_millis_opt(at_ms)
        .single()
        .unwrap_or_else(chrono::Utc::now);
    let offset = i64::from(
        state
            .config
            .timezone
            .offset_from_utc_datetime(&at.naive_utc())
            .fix()
            .local_minus_utc()
            / 60,
    );
    let mut m = serde_json::Map::new();
    for (f, v) in fields.iter().zip(measures) {
        if let Some(v) = v {
            m.insert(f.clone(), serde_json::json!(v));
        }
    }
    let mut row = Row::new();
    row.insert("id".into(), serde_json::json!(id));
    row.insert("tile_id".into(), serde_json::json!(tile));
    row.insert("occurred_at".into(), serde_json::json!(crate::iso(at)));
    row.insert("tz_offset".into(), serde_json::json!(offset));
    row.insert(
        "measures".into(),
        if m.is_empty() {
            Value::Null
        } else {
            serde_json::json!(Value::Object(m).to_string())
        },
    );
    row.insert("note".into(), serde_json::json!(note));
    row.insert("ended_at".into(), Value::Null);
    row.insert("source".into(), serde_json::json!(source.to_string()));
    row.insert(
        "created_at".into(),
        serde_json::json!(crate::iso(chrono::Utc::now())),
    );
    row.insert("updated_at".into(), serde_json::json!(state.hlc.now()));
    row.insert("deleted_at".into(), Value::Null);
    row.insert(
        "device_id".into(),
        serde_json::json!(crate::hlc::SERVER_DEVICE),
    );
    row
}

impl Db {
    /// The ids of the fields of a tile, in their order.
    pub async fn tile_field_ids(&self, user_id: &str, tile_id: &str) -> Result<Vec<String>> {
        Ok(sqlx::query("SELECT id FROM tile_field WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL ORDER BY sort_order, id")
            .bind(user_id)
            .bind(tile_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| r.get::<String, _>("id"))
            .collect())
    }

    /// The fields of a tile, in their order, with their unit as it was written (empty: none). What
    /// it means is for `crate::units` to say.
    pub async fn tile_field_units(
        &self,
        user_id: &str,
        tile_id: &str,
    ) -> Result<Vec<(String, String)>> {
        Ok(sqlx::query("SELECT id, unit FROM tile_field WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL ORDER BY sort_order, id")
            .bind(user_id)
            .bind(tile_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| (r.get("id"), r.get::<Option<String>, _>("unit").unwrap_or_default()))
            .collect())
    }

    /// These events of the user, by id.
    pub async fn events_by_ids(
        &self,
        user_id: &str,
        ids: &[String],
    ) -> Result<HashMap<String, Row>> {
        let mut out = HashMap::new();
        if ids.is_empty() {
            return Ok(out);
        }
        let marks: Vec<String> = (0..ids.len()).map(|i| format!("${}", i + 2)).collect();
        let sql = format!(
            "SELECT * FROM event WHERE user_id = $1 AND id IN ({})",
            marks.join(",")
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
        for id in ids {
            q = q.bind(id);
        }
        for r in q.fetch_all(&self.pool).await? {
            let row = crate::db::decode("event", &r)?;
            if let Some(id) = row["id"].as_str() {
                out.insert(id.to_string(), row.clone());
            }
        }
        Ok(out)
    }

    /// The events a tile already has, trashed ones included.
    pub async fn known_events(&self, user_id: &str, tile_id: &str) -> Result<Known> {
        let rows = sqlx::query("SELECT id, source FROM event WHERE user_id = $1 AND tile_id = $2")
            .bind(user_id)
            .bind(tile_id)
            .fetch_all(&self.pool)
            .await?;
        let mut known = Known::default();
        for r in rows {
            let id: String = r.get("id");
            if let Some(key) = seen_as(r.get::<Option<String>, _>("source").as_deref()) {
                known.by_source.insert(key, id.clone());
            }
            known.ids.insert(id);
        }
        Ok(known)
    }
}

/// What an event lacks that its source gives: the measures it has no value for, and its end (unless
/// the event was moved: the end would be that of another moment). What is there stays, whoever wrote
/// it. None when nothing is missing, or when it is in the trash.
fn completed(old: &Row, new: &Row) -> Option<Row> {
    if !old["deleted_at"].is_null() {
        return None;
    }
    let object = |r: &Row| -> Row {
        r.get("measures")
            .and_then(Value::as_str)
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default()
    };
    let mut row = old.clone();
    let mut measures = object(old);
    let missing: Vec<_> = object(new)
        .into_iter()
        .filter(|(field, _)| measures.get(field).is_none_or(Value::is_null))
        .collect();
    let end = old["ended_at"].is_null()
        && old["occurred_at"] == new["occurred_at"]
        && new.get("ended_at").is_some_and(|e| !e.is_null());
    if missing.is_empty() && !end {
        return None;
    }
    if !missing.is_empty() {
        measures.extend(missing);
        let text = Value::Object(measures).to_string();
        row.insert("measures".into(), json!(text));
    }
    if end {
        row.insert("ended_at".into(), new["ended_at"].clone());
    }
    Some(row)
}

/// Completes the events that are already there from what their source says (ADR 0098), for a person
/// who asked to read the history of a link again: `read` holds them as they would be made today.
/// Ids that are not there are left to [`append`]. Gives how many events changed.
pub async fn complete<'a>(
    state: &AppState,
    user_id: &str,
    read: impl IntoIterator<Item = (&'a str, &'a Row)>,
) -> Result<u32> {
    let read: Vec<(&str, &Row)> = read.into_iter().collect();
    let mut n = 0;
    for chunk in read.chunks(500) {
        let ids: Vec<String> = chunk.iter().map(|(id, _)| id.to_string()).collect();
        let there = state.db.events_by_ids(user_id, &ids).await?;
        let mut event: Vec<Row> = chunk
            .iter()
            .filter_map(|(id, new)| completed(there.get(*id)?, new))
            .collect();
        for row in &mut event {
            // A device's clock can be ahead of ours: its row must not win over what it lacks.
            if let Some(at) = row["updated_at"].as_str() {
                state.hlc.receive(at);
            }
            row.insert("updated_at".into(), json!(state.hlc.now()));
            row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
        }
        let changes = ChangeSet {
            event,
            ..Default::default()
        };
        n += changes.event.len() as u32;
        if !changes.is_empty() {
            state.db.apply_with(user_id, &changes, false).await?;
        }
    }
    Ok(n)
}

/// What a source calls the thing an event was made from: the connector, and its `uid`.
fn seen_as(source: Option<&str>) -> Option<(&'static str, String)> {
    let (connector, _) = crate::manifest::connector_of(source)?;
    let v: Value = serde_json::from_str(source?).ok()?;
    Some((connector, v["uid"].as_str()?.to_string()))
}

/// The events a tile already has. An id is made from the tile and the `uid`, but an event that came
/// with a merged tile keeps the id it had there: it is then recognised by its source.
#[derive(Default)]
pub struct Known {
    ids: HashSet<String>,
    by_source: HashMap<(&'static str, String), String>,
}

impl Known {
    pub fn contains(&self, id: &str) -> bool {
        self.ids.contains(id)
    }

    /// The id an event has in the tile, `id` (the one it would get today) when it is not there.
    pub fn id_of(&self, connector: &'static str, uid: &str, id: String) -> String {
        if self.ids.contains(&id) {
            return id;
        }
        self.by_source
            .get(&(connector, uid.to_string()))
            .cloned()
            .unwrap_or(id)
    }
}

/// Adds the entries that are not there yet in a tile (not even in the trash), skips the ones
/// erased for good, and returns (added, erased). `notify`: whether the new entries call the
/// tile's webhooks (not for a first reading, which brings the past).
pub async fn append(
    state: &AppState,
    user_id: &str,
    tile_id: &str,
    entries: Vec<NewEvent>,
    notify: bool,
) -> Result<(u32, u32)> {
    if entries.is_empty() {
        return Ok((0, 0));
    }
    let known = state.db.known_events(user_id, tile_id).await?;
    let purged = state.db.purged_event_ids(user_id).await?;
    let mut changes = ChangeSet::default();
    let mut seen = HashSet::new();
    let mut erased = 0;
    for e in entries {
        if known.contains(&e.id) || !seen.insert(e.id.clone()) {
            continue;
        }
        // It came with a merged tile, under another id.
        let source = seen_as(e.row.get("source").and_then(Value::as_str));
        if source.is_some_and(|s| known.by_source.contains_key(&s)) {
            continue;
        }
        if purged.contains(&e.id) {
            erased += 1;
            continue;
        }
        changes.event.push(e.row);
    }
    let added = changes.event.len() as u32;
    if !changes.is_empty() {
        state.db.apply_with(user_id, &changes, notify).await?;
    }
    Ok((added, erased))
}
