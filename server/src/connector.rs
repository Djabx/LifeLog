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
use serde_json::Value;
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
    /// Reads one account. It keeps its own status (last reading, error, figures) and returns an
    /// error when the reading failed; `Ok` also when another reading of it was already running.
    fn sync(&self, state: &AppState, account: &str) -> impl Future<Output = Result<()>> + Send;
}

/// The longest wait after failures, in rounds.
const MAX_SKIP: u32 = 7;

#[derive(Default)]
struct Book {
    running: HashSet<String>,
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
        crate::lock(&self.engine.0).running.remove(&self.key);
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

/// One round: reads every account that is due.
pub async fn round<L: Live>(state: &AppState, live: &L) {
    match live.accounts(state).await {
        Ok(ids) => {
            for id in ids {
                if !state.engine.due(live.id(), &id) {
                    continue;
                }
                if let Some(every) = every_of(state, live, &id).await {
                    if state
                        .engine
                        .read_within(live.id(), &id, every, live.interval())
                    {
                        continue;
                    }
                }
                // The connector records its own failures: the loop only has to go on.
                let _ = live.sync(state, &id).await;
            }
        }
        Err(e) => tracing::warn!("{}: accounts not listed: {e:#}", live.id()),
    }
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
pub struct NewEntry {
    pub id: String,
    pub row: Row,
}

/// An entry a connector brings, at `at_ms`: `measures` go to the tracker's `fields` in their order (a
/// missing one leaves its field empty), `source` is the entry's `event.source`.
pub struct Entry<'a> {
    pub tracker: &'a str,
    pub id: &'a str,
    pub at_ms: i64,
    pub fields: &'a [String],
    pub measures: &'a [Option<f64>],
    pub note: &'a str,
    pub source: &'a Value,
}

/// The row of an [`Entry`].
pub fn entry_row(state: &AppState, e: &Entry) -> Row {
    use chrono::{Offset, TimeZone};
    let Entry {
        tracker,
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
    row.insert("tracker_id".into(), serde_json::json!(tracker));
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
    /// The ids of the fields of a tracker, in their order.
    pub async fn tracker_field_ids(&self, user_id: &str, tracker_id: &str) -> Result<Vec<String>> {
        Ok(sqlx::query("SELECT id FROM tracker_field WHERE user_id = $1 AND tracker_id = $2 AND deleted_at IS NULL ORDER BY sort_order, id")
            .bind(user_id)
            .bind(tracker_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| r.get::<String, _>("id"))
            .collect())
    }

    /// Ids of all the entries of a tracker, trashed ones included.
    pub async fn tracker_event_ids(
        &self,
        user_id: &str,
        tracker_id: &str,
    ) -> Result<HashSet<String>> {
        Ok(
            sqlx::query("SELECT id FROM event WHERE user_id = $1 AND tracker_id = $2")
                .bind(user_id)
                .bind(tracker_id)
                .fetch_all(&self.pool)
                .await?
                .iter()
                .map(|r| r.get::<String, _>("id"))
                .collect(),
        )
    }
}

/// Adds the entries that are not there yet in a tracker (not even in the trash), skips the ones
/// erased for good, and returns (added, erased). `notify`: whether the new entries call the
/// tracker's webhooks (not for a first reading, which brings the past).
pub async fn append(
    state: &AppState,
    user_id: &str,
    tracker_id: &str,
    entries: Vec<NewEntry>,
    notify: bool,
) -> Result<(u32, u32)> {
    let existing = state.db.tracker_event_ids(user_id, tracker_id).await?;
    let purged = state.db.purged_event_ids(user_id).await?;
    let mut changes = ChangeSet::default();
    let mut seen = HashSet::new();
    let mut erased = 0;
    for e in entries {
        if existing.contains(&e.id) || !seen.insert(e.id.clone()) {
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
