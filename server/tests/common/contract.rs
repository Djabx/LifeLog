//! What every connector must do, whatever it reads (ADR 0065). A connector says how its fake service
//! is started and read ([`Subject`]), then `contract!(Subject)` in its test file runs each rule as a
//! test of its own. `server/tests/connectors.rs` checks that no connector is left out.

use super::*;
use axum::extract::Request as HttpRequest;
use axum::response::Response;
use axum::Router;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The tile that is fed first, and the one it is merged into. Each has one field.
pub const FED: &str = "contract-fed";
pub const KEPT: &str = "contract-kept";
/// Newer than anything the server stamps.
const LATER: &str = "9000000000000";

/// The field of one of the two tiles.
pub fn field_of(tile: &str) -> String {
    format!("{tile}-field")
}

/// A connector, as the common rules see it.
#[allow(async_fn_in_trait)]
pub trait Subject: Sized {
    /// Its id in the manifest.
    const ID: &'static str;
    /// The unit of the field both tiles have.
    const UNIT: &'static str = "";

    /// Its fake service (or its file), and a signed-in client.
    async fn start() -> (Self, Client);
    /// The first reading: links an account to the tile, or imports the file into it. Ends once read.
    async fn read(&self, c: &Client, tile: &str);
    /// Reads again. The service must give everything it gave before once more, not only what is new:
    /// the rules are about recognising it.
    async fn read_again(&self, c: &Client, tile: &str);
    /// From now on the service has one more thing to give.
    fn one_more(&self);
}

/// Runs the rules on a [`Subject`].
#[macro_export]
macro_rules! contract {
    ($subject:ty) => {
        mod every_connector {
            use super::*;
            #[tokio::test]
            async fn events_say_where_they_come_from() {
                common::contract::events_say_where_they_come_from::<$subject>().await;
            }
            #[tokio::test]
            async fn reading_again_changes_nothing() {
                common::contract::reading_again_changes_nothing::<$subject>().await;
            }
            #[tokio::test]
            async fn an_edited_note_stays() {
                common::contract::an_edited_note_stays::<$subject>().await;
            }
            #[tokio::test]
            async fn a_trashed_event_stays_in_the_trash() {
                common::contract::a_trashed_event_stays_in_the_trash::<$subject>().await;
            }
            #[tokio::test]
            async fn an_erased_event_does_not_come_back() {
                common::contract::an_erased_event_does_not_come_back::<$subject>().await;
            }
            #[tokio::test]
            async fn events_follow_a_merged_tile() {
                common::contract::events_follow_a_merged_tile::<$subject>().await;
            }
        }
    };
}

/// All the events, by id, trashed ones included.
async fn events(c: &Client) -> BTreeMap<String, Value> {
    let (_, v, _) = c
        .req("GET", "/api/v1/changes?since=0&limit=2000", None, None)
        .await;
    let all = v["changes"]["event"].as_array().cloned();
    all.unwrap_or_default()
        .into_iter()
        .map(|e| (e["id"].as_str().unwrap().to_string(), e))
        .collect()
}

async fn push(c: &Client, changes: Value) {
    let body = json!({ "changes": changes });
    let (s, v, _) = c.req("POST", "/api/v1/changes", Some(body), None).await;
    assert_eq!(
        (s, &v["summary"]["ignored"]),
        (StatusCode::OK, &json!(0)),
        "{v}"
    );
}

/// The two tiles, the first one read once.
async fn started<S: Subject>() -> (S, Client, BTreeMap<String, Value>) {
    let (s, c) = S::start().await;
    let hlc = "1795600000000-0000-dev1";
    push(
        &c,
        json!({
            "tile": [tile(FED, "Fed", hlc), tile(KEPT, "Kept", hlc)],
            "tile_field": [
                field(&field_of(FED), FED, "Value", S::UNIT),
                field(&field_of(KEPT), KEPT, "Value", S::UNIT),
            ],
        }),
    )
    .await;
    s.read(&c, FED).await;
    let first = events(&c).await;
    assert!(!first.is_empty(), "{}: nothing was read", S::ID);
    (s, c, first)
}

/// Reads again with one more thing to give, which must be all that is new: a reading that does
/// nothing would pass every other check. Gives the events without it.
async fn again<S: Subject>(
    s: &S,
    c: &Client,
    tile: &str,
    known: &BTreeMap<String, Value>,
) -> BTreeMap<String, Value> {
    s.one_more();
    s.read_again(c, tile).await;
    let (old, new): (BTreeMap<_, _>, BTreeMap<_, _>) = events(c)
        .await
        .into_iter()
        .partition(|(id, _)| known.contains_key(id));
    assert_eq!(new.len(), 1, "{}: only one thing is new: {new:#?}", S::ID);
    assert!(new.values().all(|e| e["tile_id"] == tile), "{new:#?}");
    old
}

pub async fn events_say_where_they_come_from<S: Subject>() {
    let (_s, _c, first) = started::<S>().await;
    for e in first.values() {
        let from = lifelog_server::manifest::connector_of(e["source"].as_str());
        assert_eq!(from.map(|f| f.0), Some(S::ID), "{e}");
        assert_eq!(e["tile_id"], FED, "{e}");
        assert!(e["deleted_at"].is_null(), "{e}");
    }
}

pub async fn reading_again_changes_nothing<S: Subject>() {
    let (s, c, first) = started::<S>().await;
    // The rows themselves, stamps included: a row written again is sent again to every device.
    assert_eq!(again(&s, &c, FED, &first).await, first, "{}", S::ID);
}

pub async fn an_edited_note_stays<S: Subject>() {
    let (s, c, first) = started::<S>().await;
    let (id, mut e) = first.clone().pop_first().unwrap();
    e["note"] = json!("My own words");
    e["updated_at"] = json!(format!("{LATER}-0000-dev1"));
    push(&c, json!({ "event": [e] })).await;
    let after = again(&s, &c, FED, &first).await;
    assert_eq!(after[&id]["note"], "My own words", "{}", S::ID);
}

pub async fn a_trashed_event_stays_in_the_trash<S: Subject>() {
    let (s, c, first) = started::<S>().await;
    let (id, mut e) = first.clone().pop_first().unwrap();
    e["deleted_at"] = json!("2026-12-23T10:00:00.000Z");
    e["updated_at"] = json!(format!("{LATER}-0000-dev1"));
    push(&c, json!({ "event": [e] })).await;
    let after = again(&s, &c, FED, &first).await;
    assert_eq!(after.len(), first.len(), "{}", S::ID);
    assert!(!after[&id]["deleted_at"].is_null(), "{}", S::ID);
}

pub async fn an_erased_event_does_not_come_back<S: Subject>() {
    let (s, c, first) = started::<S>().await;
    let (id, _) = first.clone().pop_first().unwrap();
    let gone = json!({ "id": id, "tbl": "event", "updated_at": format!("{LATER}-0000-dev1"), "device_id": "dev1" });
    push(&c, json!({ "purge": [gone] })).await;
    let after = again(&s, &c, FED, &first).await;
    assert_eq!(after.len(), first.len() - 1, "{}", S::ID);
    assert!(!after.contains_key(&id), "{}", S::ID);
}

pub async fn events_follow_a_merged_tile<S: Subject>() {
    let (s, c, first) = started::<S>().await;
    // What the app does: the events move with their ids, their measures go to the fields of the
    // kept tile, the merged one goes to the trash, then the links follow.
    let mut moved = first.clone();
    for e in moved.values_mut() {
        e["tile_id"] = json!(KEPT);
        if let Some(m) = e["measures"].as_str() {
            e["measures"] = json!(m.replace(&field_of(FED), &field_of(KEPT)));
        }
        e["updated_at"] = json!(format!("{LATER}-0000-dev1"));
    }
    let edited = first.keys().next().unwrap();
    moved.get_mut(edited).unwrap()["note"] = json!("My own words");
    let mut old = tile(FED, "Fed", &format!("{LATER}-0001-dev1"));
    old["deleted_at"] = json!("2026-12-23T10:00:00.000Z");
    let rows: Vec<&Value> = moved.values().collect();
    push(&c, json!({ "event": rows, "tile": [old] })).await;
    let body = json!({ "target": KEPT, "sources": [FED] });
    let (status, v, _) = c
        .req("POST", "/api/v1/tiles/merge-links", Some(body), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{v}");

    let after = again(&s, &c, KEPT, &first).await;
    let seen = |all: &BTreeMap<String, Value>| -> Vec<Value> {
        let keys = [
            "id",
            "tile_id",
            "occurred_at",
            "measures",
            "note",
            "deleted_at",
        ];
        all.values()
            .map(|e| keys.iter().map(|k| e[*k].clone()).collect())
            .collect()
    };
    assert_eq!(seen(&after), seen(&moved), "{}", S::ID);
}

// ---------- helpers for the subjects ----------

/// A switch for [`Subject::one_more`].
#[derive(Clone, Default)]
pub struct More(Arc<AtomicBool>);

impl More {
    pub fn on(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_on(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    /// The fake service `app`, which answers with `with` where it gives something once switched on.
    pub fn over(
        &self,
        app: Router,
        with: impl Fn(&HttpRequest) -> Option<Response> + Clone + Send + Sync + 'static,
    ) -> Router {
        let more = self.clone();
        Router::new().fallback(axum::routing::any(move |req: HttpRequest| {
            let (app, answer) = (app.clone(), more.is_on().then(|| with(&req)).flatten());
            async move {
                match answer {
                    Some(r) => r,
                    None => app.oneshot(req).await.unwrap(),
                }
            }
        }))
    }
}

/// An account of a live connector, read through the generic routes.
pub struct Account {
    connector: &'static str,
    id: String,
}

impl Account {
    /// Adds it, and waits for its first reading.
    pub async fn add(c: &Client, connector: &'static str, form: Value) -> Account {
        let uri = format!("/api/v1/connectors/{connector}/accounts");
        let (s, v, _) = c.req("POST", &uri, Some(form), None).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        let id = v["account"]["id"].as_str().unwrap().to_string();
        let a = Account { connector, id };
        a.settled(c, 0, &Value::Null).await;
        a
    }

    async fn now(&self, c: &Client) -> Value {
        let uri = format!("/api/v1/connectors/{}/accounts", self.connector);
        let (_, v, _) = c.req("GET", &uri, None, None).await;
        let all = v["accounts"].as_array().unwrap();
        all.iter().find(|a| a["id"] == self.id).unwrap().clone()
    }

    /// Waits for a reading of its links that ended after `since`.
    async fn settled(&self, c: &Client, links: usize, since: &Value) {
        for _ in 0..1500 {
            let a = self.now(c).await;
            if a["syncing"] == false
                && !a["last_sync_at"].is_null()
                && a["last_sync_at"] != *since
                && (links == 0 || a["stats"]["links"] == links || !a["last_error"].is_null())
            {
                assert!(a["last_error"].is_null(), "{a}");
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{}: the account was never read", self.connector);
    }

    /// Links it to a tile, and waits for the reading that follows.
    pub async fn link(&self, c: &Client, tile: &str, settings: Value) {
        let before = self.now(c).await["last_sync_at"].clone();
        let uri = format!("/api/v1/connectors/{}/links", self.connector);
        let body = json!({ "account_id": self.id, "tile_id": tile, "settings": settings });
        let (s, v, _) = c.req("POST", &uri, Some(body), None).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        self.settled(c, 1, &before).await;
    }

    /// Asks for a reading, and waits for it.
    pub async fn sync(&self, c: &Client) {
        let before = self.now(c).await["last_sync_at"].clone();
        let uri = format!(
            "/api/v1/connectors/{}/accounts/{}/sync",
            self.connector, self.id
        );
        let (s, v, _) = c.req("POST", &uri, None, None).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        self.settled(c, 1, &before).await;
    }

    /// Changes the settings of its link, and waits for the reading that follows.
    pub async fn set(&self, c: &Client, settings: Value) {
        let now = self.now(c).await;
        let uri = format!(
            "/api/v1/connectors/{}/links/{}/settings",
            self.connector,
            now["links"][0]["id"].as_str().unwrap()
        );
        let (s, v, _) = c.req("PATCH", &uri, Some(settings), None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        self.settled(c, 1, &now["last_sync_at"]).await;
    }
}

/// Sends a file to a connector that imports them, runs the import and waits for its end.
pub async fn import(c: &Client, connector: &str, file: Vec<u8>, run: Value) {
    let uri = format!("/api/v1/import/{connector}");
    let (s, _, v) = c.raw("POST", &uri, file, &[]).await;
    let v: Value = serde_json::from_slice(&v).unwrap_or(Value::Null);
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let job = format!("{uri}/{}", v["id"].as_str().unwrap());
    let (s, v, _) = c.req("POST", &format!("{job}/run"), Some(run), None).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    for _ in 0..500 {
        let (_, v, _) = c.req("GET", &job, None, None).await;
        assert_ne!(v["state"], "failed", "{v}");
        if v["state"] == "done" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{connector}: the import did not finish");
}
