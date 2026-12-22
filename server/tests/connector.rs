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
                    .state
            };
            state
                .db
                .set_connector_link_state(&link.id, &json!({ "epoch": 2, "reset": true }))
                .await
                .unwrap();
            state
                .db
                .set_connector_link_state(&link.id, &json!({ "since": 5 }))
                .await
                .unwrap();
            assert_eq!(get().await, json!({ "epoch": 2, "since": 5 }), "{url} {id}");
            // The reader's own epoch (calendar and forge carry it forward) is the one kept.
            state
                .db
                .set_connector_link_state(&link.id, &json!({ "epoch": 3 }))
                .await
                .unwrap();
            assert_eq!(get().await, json!({ "epoch": 3 }), "{url} {id}");
        }
    }
}
