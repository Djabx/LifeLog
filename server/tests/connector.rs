//! What live connectors share: one reading per account at a time, a longer wait after failures,
//! and the loop that reads every account.

mod common;

use anyhow::{bail, Result};
use common::*;
use lifelog_server::connector::{self, Live};
use lifelog_server::AppState;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A connector with two accounts, `ok` and `bad`, that records every reading.
#[derive(Clone, Default)]
struct Fake {
    seen: Arc<Mutex<Vec<String>>>,
    /// The user the accounts belong to, when the test has a schedule for them.
    owner: Option<String>,
}

impl Live for Fake {
    fn id(&self) -> &'static str {
        "fake"
    }
    fn interval(&self) -> Duration {
        Duration::from_millis(10)
    }
    fn first_delay(&self) -> Duration {
        Duration::from_millis(1)
    }
    async fn owner(&self, _: &AppState, _: &str) -> Result<Option<String>> {
        Ok(self.owner.clone())
    }
    async fn accounts(&self, _: &AppState) -> Result<Vec<String>> {
        Ok(vec!["ok".into(), "bad".into()])
    }
    async fn sync(&self, state: &AppState, account: &str) -> Result<()> {
        self.seen.lock().unwrap().push(account.into());
        let ok = account == "ok";
        state.engine.record("fake", account, ok);
        if ok {
            Ok(())
        } else {
            bail!("down")
        }
    }
}

fn count(f: &Fake, id: &str) -> usize {
    f.seen.lock().unwrap().iter().filter(|a| *a == id).count()
}

#[test]
fn a_request_during_a_reading_is_kept_for_its_end() {
    let engine = connector::Engine::default();
    assert!(engine.ask("x", "a"), "nothing is running");
    let g = engine.guard("x", "a").unwrap();
    assert!(!engine.ask("x", "a"));
    let g = g.done().expect("asked meanwhile");
    assert!(engine.running("x", "a"), "no gap between the two");
    assert!(g.done().is_none());
    let next = engine.guard("x", "a").expect("free again");
    // A reading that stops half way forgets the request with the rest.
    engine.ask("x", "a");
    drop(next);
    assert!(engine.guard("x", "a").unwrap().done().is_none());
}

#[tokio::test]
async fn a_failing_account_is_read_less_and_less_often() {
    let state = state_with(|_| {}).await;
    let fake = Fake::default();
    for _ in 0..16 {
        connector::round(&state, &fake).await;
    }
    assert_eq!(count(&fake, "ok"), 16);
    // Rounds 1, 2, 4, 8, 16: the wait doubles after each failure.
    assert_eq!(count(&fake, "bad"), 5);
}

#[tokio::test]
async fn a_reading_that_works_again_goes_back_to_every_round() {
    let state = state_with(|_| {}).await;
    state.engine.record("fake", "x", false);
    state.engine.record("fake", "x", false);
    assert!(!state.engine.due("fake", "x"));
    state.engine.record("fake", "x", true);
    assert!(state.engine.due("fake", "x"));
}

#[tokio::test]
async fn one_reading_per_account_at_a_time() {
    let state = state_with(|_| {}).await;
    let first = state.engine.guard("fake", "a").expect("free");
    assert!(state.engine.running("fake", "a"));
    assert!(state.engine.guard("fake", "a").is_none());
    // Another account, or the same id of another connector, is not held.
    assert!(state.engine.guard("fake", "b").is_some());
    assert!(state.engine.guard("other", "a").is_some());
    drop(first);
    assert!(!state.engine.running("fake", "a"));
    assert!(state.engine.guard("fake", "a").is_some());
}

#[tokio::test]
async fn the_loop_reads_every_account() {
    let state = state_with(|_| {}).await;
    let fake = Fake::default();
    let task = tokio::spawn(connector::run(state, fake.clone()));
    tokio::time::timeout(Duration::from_secs(40), async {
        while count(&fake, "ok") < 2 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("read more than once");
    task.abort();
    assert!(count(&fake, "bad") >= 1);
}

/// Accounts named `<lane>:<name>`: `slow:*` go on until the account of another lane was read.
#[derive(Default)]
struct Lanes {
    ids: Vec<&'static str>,
    /// Being read now, and the most seen at once in the slow lane and in all.
    now: Mutex<Vec<String>>,
    most: Mutex<(usize, usize)>,
    done: Mutex<Vec<String>>,
    other: tokio::sync::Notify,
}

impl Live for Lanes {
    fn id(&self) -> &'static str {
        "lanes"
    }
    fn interval(&self) -> Duration {
        Duration::from_secs(3600)
    }
    fn first_delay(&self) -> Duration {
        Duration::ZERO
    }
    async fn accounts(&self, _: &AppState) -> Result<Vec<String>> {
        Ok(self.ids.iter().map(|i| i.to_string()).collect())
    }
    async fn lane(&self, _: &AppState, account: &str) -> Result<String> {
        match account.split_once(':') {
            Some((lane, _)) => Ok(lane.into()),
            None => bail!("no lane"),
        }
    }
    async fn sync(&self, _: &AppState, account: &str) -> Result<()> {
        {
            let mut now = self.now.lock().unwrap();
            now.push(account.into());
            let slow = now.iter().filter(|a| a.starts_with("slow:")).count();
            let mut most = self.most.lock().unwrap();
            *most = (most.0.max(slow), most.1.max(now.len()));
        }
        if account == "slow:1" {
            self.other.notified().await;
        } else {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        if account == "fast:1" {
            self.other.notify_one();
        }
        self.now.lock().unwrap().retain(|a| a != account);
        self.done.lock().unwrap().push(account.into());
        Ok(())
    }
}

#[tokio::test]
async fn a_slow_account_only_holds_its_lane() {
    let state = state_with(|_| {}).await;
    let live = Lanes {
        ids: vec!["slow:1", "slow:2", "fast:1", "unknown"],
        ..Default::default()
    };
    // Read one after the other, `slow:1` would wait for `fast:1` forever.
    tokio::time::timeout(Duration::from_secs(10), connector::round(&state, &live))
        .await
        .expect("the lanes are read at once");
    let done = live.done.lock().unwrap().clone();
    assert_eq!(done.len(), 4, "{done:?}");
    let at = |id: &str| done.iter().position(|d| d == id).unwrap();
    assert!(at("fast:1") < at("slow:1") && at("slow:1") < at("slow:2"));
    assert_eq!(live.most.lock().unwrap().0, 1, "one at a time in a lane");
}

#[tokio::test]
async fn a_round_reads_four_lanes_at_most() {
    let state = state_with(|_| {}).await;
    let live = Lanes {
        ids: vec!["a:1", "b:1", "c:1", "d:1", "e:1", "f:1"],
        ..Default::default()
    };
    connector::round(&state, &live).await;
    assert_eq!(live.done.lock().unwrap().len(), 6);
    assert_eq!(live.most.lock().unwrap().1, 4);
}

#[tokio::test]
async fn forgetting_an_account_ends_its_wait() {
    let state = state_with(|_| {}).await;
    for _ in 0..3 {
        state.engine.record("fake", "x", false);
    }
    assert!(!state.engine.due("fake", "x"));
    state.engine.forget("fake", "x");
    assert!(state.engine.due("fake", "x"));
}

#[tokio::test]
async fn a_user_who_wants_fewer_readings_is_read_less_often() {
    let state = state_with(|_| {}).await;
    let user = state.db.create_user(Some("Alex")).await.unwrap();
    state
        .db
        .set_read_every(&user.id, "fake", Some(180))
        .await
        .unwrap();
    let fake = Fake {
        owner: Some(user.id.clone()),
        ..Default::default()
    };
    for _ in 0..4 {
        connector::round(&state, &fake).await;
    }
    // Read once, then nothing before three hours have passed.
    assert_eq!(count(&fake, "ok"), 1);
    // Back to the default: every round again.
    state
        .db
        .set_read_every(&user.id, "fake", None)
        .await
        .unwrap();
    for _ in 0..3 {
        connector::round(&state, &fake).await;
    }
    assert_eq!(count(&fake, "ok"), 4);
}

#[tokio::test]
async fn a_schedule_shorter_than_the_interval_changes_nothing() {
    let state = state_with(|_| {}).await;
    let user = state.db.create_user(Some("Alex")).await.unwrap();
    // The fake reads every 10 ms: asking for 30 minutes is longer, so 'every minute' cannot be
    // tested with it; an unknown owner has no schedule at all.
    state
        .db
        .set_read_every(&user.id, "fake", Some(30))
        .await
        .unwrap();
    let fake = Fake::default();
    for _ in 0..3 {
        connector::round(&state, &fake).await;
    }
    assert_eq!(count(&fake, "ok"), 3);
}

/// ADR 0042: the `epoch` a reimport wrote stays in a link's state whatever a reader writes after it
/// (Lichess and Steam write only their own keys), and a reader that sets it wins.
#[tokio::test]
async fn a_reader_cannot_lose_the_epoch_of_a_reimport() {
    use serde_json::{json, Map};
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data =
            json!({ "changes": { "tile": [tile("t1", "Games", "1795600000000-0000-dev1")] }});
        c.req("POST", "/api/v1/changes", Some(data), None).await;
        let (_, me, _) = c.req("GET", "/api/v1/me", None, None).await;
        let uid = me["user"]["id"].as_str().unwrap().to_string();
        let settings = Map::new();
        // Every connector with readers of its own keeps the contract, not only one of them.
        for id in ["steam", "lichess", "forge", "calendar", "garmin"] {
            let acc = state
                .db
                .insert_connector_account(&uid, id, "Account", &settings, None)
                .await
                .unwrap();
            let link = state
                .db
                .insert_connector_link(&uid, &acc.id, id, "t1", &settings)
                .await
                .unwrap();
            let get = || async {
                state
                    .db
                    .connector_link(&uid, &link.id)
                    .await
                    .unwrap()
                    .unwrap()
            };
            let save = |at: lifelog_server::accounts::Link, to: serde_json::Value| {
                let db = &state.db;
                async move { db.save_connector_link_state(&at, &to).await.unwrap() }
            };
            // As a reimport does, then what a reader that knows nothing of it writes.
            assert!(save(get().await, json!({ "epoch": 2, "reset": true })).await);
            assert!(save(get().await, json!({ "since": 5 })).await);
            let read = get().await;
            assert_eq!(read.state, json!({ "epoch": 2, "since": 5 }), "{url} {id}");
            // The reader's own epoch (calendar and forge carry it forward) is the one kept.
            assert!(save(read.clone(), json!({ "epoch": 3 })).await);
            assert_eq!(get().await.state, json!({ "epoch": 3 }), "{url} {id}");
            // What a reading began with has changed: it keeps nothing.
            assert!(!save(read, json!({ "since": 6 })).await);
            let mut old = get().await;
            old.tile_id = "t0".into();
            assert!(!save(old.clone(), json!({ "since": 7 })).await);
            old.tile_id = "t1".into();
            old.settings.insert("what".into(), json!("else"));
            assert!(!save(old, json!({ "since": 8 })).await);
            assert_eq!(get().await.state, json!({ "epoch": 3 }), "{url} {id}");
        }
    }
}
