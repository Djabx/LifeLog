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
async fn lichess_plugs_into_the_engine() {
    use lifelog_server::lichess;
    let state = state_with(|_| {}).await;
    let live = lichess::Connector;
    assert_eq!(
        (live.id(), live.interval()),
        ("lichess", Duration::from_secs(30 * 60))
    );
    assert!(live.accounts(&state).await.unwrap().is_empty());
    // An account removed between the list and the reading is nothing to read, not a failure.
    live.sync(&state, "gone").await.unwrap();
    assert!(!state.engine.running("lichess", "gone"));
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
