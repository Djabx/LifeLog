//! What every live connector shares: who is being read right now, when to read each account
//! again (with a longer wait after failures), and how new entries are written.
//!
//! A live connector (calendars, forges, Lichess…) keeps its own accounts and knows how to read
//! one of them ([`Live`]). It does not run its own loop: [`run`] reads every account of a
//! connector, forever, and a reading of one account never overlaps another of the same account,
//! whether the loop or a user asked for it ([`Engine::guard`]). Its manifest
//! (`app/src/lib/connectors/manifests/<id>.json`) says how often.

use crate::db::{ChangeSet, Db, Row};
use crate::AppState;
use anyhow::Result;
use sqlx::Row as _;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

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
        if ok {
            book.failing.remove(&key(kind, id));
        } else {
            let n = book.failing.get(&key(kind, id)).map_or(0, |f| f.0) + 1;
            let skip = ((1u32 << (n - 1).min(3)) - 1).min(MAX_SKIP);
            book.failing.insert(key(kind, id), (n, skip));
        }
    }

    /// Forgets the failures of an account (a user asked for a reading, or removed the account).
    pub fn forget(&self, kind: &str, id: &str) {
        crate::lock(&self.0).failing.remove(&key(kind, id));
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

/// One round: reads every account that is due.
pub async fn round<L: Live>(state: &AppState, live: &L) {
    match live.accounts(state).await {
        Ok(ids) => {
            for id in ids {
                if !state.engine.due(live.id(), &id) {
                    continue;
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

impl Db {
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
