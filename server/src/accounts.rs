//! Accounts of the connectors that are described by their manifest alone.
//!
//! A manifest (`connectors/<id>/manifest.json`) says what identifies an account and what is
//! secret (`form`), and what can be chosen for each tile the account feeds (`settings`). This
//! module does the rest for every such connector: it checks what a request sends against those
//! fields, keeps the secrets sealed with the server key, serves the routes
//! (`/api/v1/connectors/{id}/accounts` and `/links`), reads each account on a schedule and keeps
//! its status. A connector only brings a [`Reader`]: how to check an account, and how to read it.

use crate::auth::{require_user, require_user_limited};
use crate::connector::Live;
use crate::db::{now, Db};
use crate::error::{bad, AppError, Coded};
use crate::manifest::{clean_account, clean_secrets, clean_settings, exists};
use crate::sourced::Removal;
use crate::AppState;
use anyhow::{anyhow, Result};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::Row as _;
use std::future::Future;
use std::marker::PhantomData;
use std::time::Duration;

tokio::task_local! {
    /// What the reading in progress reports for the diagnostic panel (see `report`).
    static DETAILS: std::cell::RefCell<Map<String, Value>>;
}

/// Most items kept per reported list: a library of thousands of games must not fill the table.
const MAX_ITEMS: usize = 50;

/// Reports a list for the diagnostic panel of the reading in progress: `key` is one of the
/// manifest's `diagnostics`, each item `{label, sub?, status?}` (all text). It does nothing outside a reading.
/// The first `MAX_ITEMS` are kept, with the real `total`.
pub fn report(key: &str, items: Vec<Value>) {
    let _ = DETAILS.try_with(|d| {
        let mut d = d.borrow_mut();
        // Several links of an account report the same list: they add up.
        let entry = d
            .entry(key.to_string())
            .or_insert_with(|| json!({ "total": 0, "items": [] }));
        let total = entry["total"].as_u64().unwrap_or(0) as usize + items.len();
        let mut kept = entry["items"].as_array().cloned().unwrap_or_default();
        kept.extend(items);
        kept.truncate(MAX_ITEMS);
        *entry = json!({ "total": total, "items": kept });
    });
}

/// How a reading went, as kept for the diagnostic panel.
#[derive(Debug, Clone, Serialize)]
pub struct Reading {
    pub id: String,
    pub at: String,
    pub duration_ms: i64,
    pub ok: bool,
    pub added: i64,
    pub error: Option<String>,
    pub details: Value,
}

/// Readings kept per account, and for how many days.
const KEEP_READINGS: i64 = 30;
const KEEP_DAYS: i64 = 30;

/// An account of a connector.
#[derive(Debug, Clone)]
pub struct Account {
    pub id: String,
    pub user_id: String,
    pub connector: String,
    /// What the connector calls it (a player name), for the screens.
    pub name: String,
    /// The plain values of its `form`.
    pub settings: Map<String, Value>,
    /// The secrets of its `form`, sealed (JSON).
    pub secret: Option<String>,
    /// What the connector keeps from one reading to the next.
    pub state: Value,
    pub created_at: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub stats: Option<Value>,
}

/// An account feeding a tile, with the `settings` of the manifest.
#[derive(Debug, Clone, Serialize)]
pub struct Link {
    pub id: String,
    #[serde(skip)]
    pub user_id: String,
    pub account_id: String,
    pub connector: String,
    pub tile_id: String,
    pub settings: Map<String, Value>,
    #[serde(skip)]
    pub state: Value,
    pub created_at: String,
}

/// A stream an account offers beyond the manifest's fixed ones (a calendar of a CalDAV account):
/// ticking it makes a link with these `settings`.
#[derive(Debug, Clone, Serialize)]
pub struct Discovered {
    pub key: String,
    pub name: String,
    pub settings: Map<String, Value>,
}

/// An account that passed [`Reader::check`].
pub struct Checked {
    pub name: String,
    pub settings: Map<String, Value>,
}

/// What a connector brings to this module.
pub trait Reader: Send + Sync + 'static {
    /// The id of the connector in its manifest.
    const ID: &'static str;

    /// Checks an account when it is added with the service: its name, and the values to keep
    /// (a vanity name turned into an id…).
    fn check(
        state: &AppState,
        settings: Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> impl Future<Output = Result<Checked>> + Send;

    /// Whether an account checked with new secrets is still the same one, when the service can tell:
    /// a key of someone else must not feed the tiles of this account.
    fn same_account(_before: &Account, _now: &Checked) -> bool {
        true
    }

    /// The lane of an account ([`Live::lane`]): its host when the service is one of many, its id when
    /// the service limits each key apart. By default one account of the connector is read at a time.
    fn lane(_account: &Account) -> String {
        String::new()
    }

    /// The streams this account offers beyond the manifest's (none by default).
    fn streams(
        _state: &AppState,
        _account: &Account,
        _secrets: &Map<String, Value>,
    ) -> impl Future<Output = Result<Vec<Discovered>>> + Send {
        async { Ok(Vec::new()) }
    }

    /// Whether a link whose settings change reads again from the start (the new settings may match
    /// older data), keeping only its `epoch`. Otherwise it keeps its cursor.
    const RESTART_ON_SETTINGS: bool = false;

    /// Whether reading a link with these settings from the start gives back all it brought before.
    /// `false` when the service only tells what changes (Steam's time played): its cursor is then
    /// never dropped by a merge.
    fn rereads(_settings: &Map<String, Value>) -> bool {
        true
    }

    /// Checks what a link of this account to a tile asks for (the values are already checked
    /// against the manifest's `settings`): what only the connector can tell, a date that must make
    /// sense, an address list that must not be empty.
    fn check_link(_account: &Account, _settings: &Map<String, Value>) -> Result<()> {
        Ok(())
    }

    /// Reads an account into the tiles it feeds. Returns the figures to show.
    fn read(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
        links: &[Link],
    ) -> impl Future<Output = Result<Value>> + Send;
}

/// Every connector that has accounts here: the one place to add a name.
macro_rules! readers {
    ($($id:literal => $r:ty),* $(,)?) => {
        /// The ids of the connectors served by this module.
        pub const CONNECTORS: &[&str] = &[$($id),*];

        async fn check_with(
            connector: &str,
            state: &AppState,
            settings: Map<String, Value>,
            secrets: &Map<String, Value>,
        ) -> Result<Checked> {
            match connector {
                $($id => <$r as Reader>::check(state, settings, secrets).await,)*
                _ => Err(anyhow!("unknown connector")),
            }
        }

        fn same_account_with(connector: &str, before: &Account, now: &Checked) -> bool {
            match connector {
                $($id => <$r as Reader>::same_account(before, now),)*
                _ => false,
            }
        }

        async fn streams_with(
            connector: &str,
            state: &AppState,
            account: &Account,
            secrets: &Map<String, Value>,
        ) -> Result<Vec<Discovered>> {
            match connector {
                $($id => <$r as Reader>::streams(state, account, secrets).await,)*
                _ => Ok(Vec::new()),
            }
        }

        fn restarts_on_settings(connector: &str) -> bool {
            match connector {
                $($id => <$r as Reader>::RESTART_ON_SETTINGS,)*
                _ => false,
            }
        }

        /// [`Reader::rereads`], whatever the connector.
        pub(crate) fn rereads(connector: &str, settings: &Map<String, Value>) -> bool {
            match connector {
                $($id => <$r as Reader>::rereads(settings),)*
                _ => false,
            }
        }

        fn check_link_with(
            connector: &str,
            account: &Account,
            settings: &Map<String, Value>,
        ) -> Result<()> {
            match connector {
                $($id => <$r as Reader>::check_link(account, settings),)*
                _ => Ok(()),
            }
        }

        /// Reads an account now (`None`: another reading was running), whatever the connector.
        async fn read_now(state: &AppState, acc: &Account) -> Result<Option<Value>> {
            match acc.connector.as_str() {
                $($id => sync::<$r>(state, acc).await,)*
                _ => Ok(None),
            }
        }

        /// Starts the schedule of every connector served here.
        pub fn spawn_all(state: &AppState) {
            $(tokio::spawn(crate::connector::run(state.clone(), Generic::<$r>::new()));)*
        }
    };
}

// The connectors that implement `Reader` in `../connectors/<id>/server` (see build.rs).
include!(concat!(env!("OUT_DIR"), "/connector_readers.rs"));

/// A [`Reader`] on the schedule of the connector engine.
pub struct Generic<R>(PhantomData<R>);

impl<R> Generic<R> {
    pub fn new() -> Self {
        Self(PhantomData)
    }
}

impl<R> Default for Generic<R> {
    fn default() -> Self {
        Self::new()
    }
}

impl<R: Reader> Live for Generic<R> {
    fn id(&self) -> &'static str {
        R::ID
    }
    fn interval(&self) -> Duration {
        crate::manifest::interval(R::ID)
    }
    fn first_delay(&self) -> Duration {
        Duration::from_secs(120)
    }
    async fn accounts(&self, state: &AppState) -> Result<Vec<String>> {
        state.db.connector_account_ids(R::ID).await
    }
    async fn owner(&self, state: &AppState, account: &str) -> Result<Option<String>> {
        state.db.owner_of("connector_account", account).await
    }
    async fn lane(&self, state: &AppState, account: &str) -> Result<String> {
        let acc = state.db.connector_account_by_id(account).await?;
        Ok(acc.as_ref().map(R::lane).unwrap_or_default())
    }
    /// Reads the account once. A reading asked for meanwhile goes on in the background: a round must
    /// not wait for one person's requests (ADR 0083).
    async fn sync(&self, state: &AppState, account: &str) -> Result<()> {
        let Some(acc) = state.db.connector_account_by_id(account).await? else {
            return Ok(());
        };
        let Some(guard) = state.engine.guard(R::ID, &acc.id) else {
            return Ok(());
        };
        let result = read_once::<R>(state, &acc).await;
        if let Some(asked) = guard.done() {
            drop(asked);
            spawn_read(state, &acc);
        }
        result.map(|_| ())
    }
}

/// Reads an account, again if something was changed meanwhile, with its status kept (`None`:
/// another reading was running).
pub async fn sync<R: Reader>(state: &AppState, acc: &Account) -> Result<Option<Value>> {
    let Some(mut guard) = state.engine.guard(R::ID, &acc.id) else {
        return Ok(None);
    };
    let mut result = read_once::<R>(state, acc).await;
    while let Some(again) = guard.done() {
        guard = again;
        // What was changed may be the account itself.
        let Some(acc) = state.db.connector_account_by_id(&acc.id).await? else {
            break;
        };
        result = read_once::<R>(state, &acc).await;
    }
    result.map(Some)
}

async fn read_once<R: Reader>(state: &AppState, acc: &Account) -> Result<Value> {
    let started = std::time::Instant::now();
    let (result, details) = DETAILS
        .scope(Default::default(), async {
            let result = async {
                let secrets = open_secrets(state, acc)?;
                let links = state.db.connector_links_of(&acc.id).await?;
                R::read(state, acc, &secrets, &links).await
            }
            .await;
            (result, DETAILS.with(|d| d.take()))
        })
        .await;
    state.engine.record(R::ID, &acc.id, result.is_ok());
    let error = result.as_ref().err().map(crate::error::describe);
    let added = result
        .as_ref()
        .ok()
        .and_then(|s| s["added"].as_i64())
        .unwrap_or(0);
    match &result {
        Ok(stats) => {
            tracing::info!("{} read for {}: {stats}", R::ID, acc.name);
            state
                .db
                .connector_account_synced(&acc.id, None, Some(stats))
                .await?
        }
        Err(e) => {
            tracing::warn!("{} not read: {e:#}", R::ID);
            state
                .db
                .connector_account_synced(&acc.id, error.as_deref(), None)
                .await?;
        }
    }
    // The panel is a help: a reading that cannot be noted is still a reading.
    if let Err(e) = state
        .db
        .add_connector_reading(
            acc,
            started.elapsed().as_millis() as i64,
            error.as_deref(),
            added,
            &Value::Object(details),
        )
        .await
    {
        tracing::warn!("{} reading not noted: {e:#}", R::ID);
    }
    result
}

/// Reads an account now, in the background, whatever the connector (a request asked for it): at
/// once, or right after the reading that is going on.
fn spawn_read(state: &AppState, acc: &Account) {
    if !state.engine.ask(&acc.connector, &acc.id) {
        return;
    }
    let (state, connector, id) = (state.clone(), acc.connector.clone(), acc.id.clone());
    tokio::spawn(async move {
        // Another request may have started one since: it may have read the links before this change.
        while state.engine.ask(&connector, &id) {
            // What was changed may be the account itself (its key, or it is gone).
            let Ok(Some(acc)) = state.db.connector_account_by_id(&id).await else {
                break;
            };
            if !matches!(read_now(&state, &acc).await, Ok(None)) {
                break;
            }
        }
    });
}

/// Whether a link has no cursor: never read, or restarted.
pub(crate) fn unread(link: &Link) -> bool {
    link.state
        .as_object()
        .is_none_or(|s| s.keys().all(|k| k == EPOCH))
}

/// [`spawn_read`], from the id of the account.
pub(crate) async fn read_soon(state: &AppState, uid: &str, account: &str) -> Result<()> {
    if let Some(acc) = state.db.connector_account(uid, account).await? {
        spawn_read(state, &acc);
    }
    Ok(())
}

/// The secrets of an account, opened.
pub fn open_secrets(state: &AppState, acc: &Account) -> Result<Map<String, Value>> {
    let Some(sealed) = &acc.secret else {
        return Ok(Map::new());
    };
    let plain = state
        .secrets
        .as_ref()
        .ok_or_else(|| anyhow!("the server has no secret key"))?
        .open(sealed)?;
    Ok(serde_json::from_str(&plain)?)
}

// ---------- routes ----------

fn known(connector: &str) -> Result<(), AppError> {
    if CONNECTORS.contains(&connector) && exists(connector) {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

/// An account as the app sees it: never its secrets, only which ones are kept.
fn view(state: &AppState, a: &Account, links: &[Link]) -> Value {
    json!({
        "id": a.id,
        "connector": a.connector,
        "name": a.name,
        "settings": a.settings,
        "stored": secret_keys(state, a),
        "last_sync_at": a.last_sync_at,
        "last_error": a.last_error,
        "stats": a.stats,
        "syncing": state.engine.running(&a.connector, &a.id),
        "links": links.iter().filter(|l| l.account_id == a.id).collect::<Vec<_>>(),
    })
}

fn secret_keys(state: &AppState, a: &Account) -> Vec<String> {
    open_secrets(state, a)
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default()
}

/// GET /api/v1/connectors/{id}/accounts — the accounts and their links.
pub async fn accounts(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(connector): Path<String>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let accounts = state.db.connector_accounts_of(&uid, &connector).await?;
    let links = state.db.connector_links_of_user(&uid, &connector).await?;
    Ok(Json(json!({
        "accounts": accounts.iter().map(|a| view(&state, a, &links)).collect::<Vec<_>>(),
    })))
}

/// POST /api/v1/connectors/{id}/accounts — adds an account: the body is the manifest's `form`,
/// checked against it, then by the connector with the service; the secrets are sealed.
pub async fn add_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(connector): Path<String>,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let (settings, secrets) = clean_account(&connector, &body).map_err(AppError::BadRequest)?;
    let box_ = secret_box(&state)?;
    let Checked { name, settings } = check_with(&connector, &state, settings, &secrets)
        .await
        .map_err(bad)?;
    let sealed = seal(box_, secrets)?;
    let acc = state
        .db
        .insert_connector_account(&uid, &connector, &name, &settings, sealed.as_deref())
        .await?;
    spawn_read(&state, &acc);
    Ok((
        StatusCode::CREATED,
        Json(json!({ "account": view(&state, &acc, &[]) })),
    ))
}

fn secret_box(state: &AppState) -> Result<&crate::secret::SecretBox, AppError> {
    state.secrets.as_ref().ok_or_else(|| {
        AppError::from(Coded::new(
            "accounts.no_key",
            "the server has no encryption key",
        ))
    })
}

fn seal(
    with: &crate::secret::SecretBox,
    secrets: Map<String, Value>,
) -> Result<Option<String>, AppError> {
    if secrets.is_empty() {
        return Ok(None);
    }
    let sealed = with.seal(&Value::Object(secrets).to_string());
    Ok(Some(sealed.map_err(bad)?))
}

/// PATCH /api/v1/connectors/{id}/accounts/{account} — new secrets (an expired key, a changed
/// password) for an account that keeps its links: the secret fields of the manifest's `form`,
/// checked with the service like those of a new account. What is left out stays.
pub async fn replace_secrets(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let acc = owned(&state, &uid, &connector, &id).await?;
    let box_ = secret_box(&state)?;
    // Secrets that cannot be opened (the server's own key was lost) are replaced as a whole.
    let mut secrets = open_secrets(&state, &acc).unwrap_or_default();
    let new =
        clean_secrets(&connector, &acc.settings, &secrets, &body).map_err(AppError::BadRequest)?;
    secrets.extend(new);
    let checked = check_with(&connector, &state, acc.settings.clone(), &secrets)
        .await
        .map_err(bad)?;
    if !same_account_with(&connector, &acc, &checked) {
        return Err(Coded::new(
            "accounts.other_account",
            format!("this key belongs to another account ({})", checked.name),
        )
        .with("name", checked.name)
        .into());
    }
    let sealed = seal(box_, secrets)?;
    state
        .db
        .set_connector_account(&uid, &id, &checked, sealed.as_deref())
        .await?;
    // It was failing, perhaps for a while: it is read at once.
    state.engine.forget(&connector, &id);
    let acc = owned(&state, &uid, &connector, &id).await?;
    spawn_read(&state, &acc);
    let links = state.db.connector_links_of(&id).await?;
    let mut v = view(&state, &acc, &links);
    v["syncing"] = json!(true);
    Ok(Json(json!({ "account": v })))
}

async fn owned(
    state: &AppState,
    uid: &str,
    connector: &str,
    id: &str,
) -> Result<Account, AppError> {
    state
        .db
        .connector_account(uid, id)
        .await?
        .filter(|a| a.connector == connector)
        .ok_or(AppError::NotFound)
}

/// GET /api/v1/connectors/{id}/accounts/{account}/streams — what the account offers besides the
/// manifest's streams (the calendars of a CalDAV account), asked of the service.
pub async fn account_streams(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let acc = owned(&state, &uid, &connector, &id).await?;
    let secrets = open_secrets(&state, &acc).map_err(bad)?;
    let streams = streams_with(&connector, &state, &acc, &secrets)
        .await
        .map_err(bad)?;
    Ok(Json(json!({ "streams": streams })))
}

/// GET /api/v1/connectors/{id}/accounts/{account}/diagnostics — the last readings of the account,
/// newest first, each with the lists its connector reported (never a secret: only what the
/// connector chose to report).
pub async fn diagnostics(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    owned(&state, &uid, &connector, &id).await?;
    let readings = state.db.connector_readings(&uid, &id).await?;
    Ok(Json(json!({ "readings": readings })))
}

/// POST /api/v1/connectors/{id}/accounts/{account}/sync — reads it now, in the background.
pub async fn sync_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    known(&connector)?;
    let uid = require_user_limited(&state, &jar, "account-sync").await?;
    let acc = owned(&state, &uid, &connector, &id).await?;
    // Asked by hand: an account that kept failing is read again at once.
    state.engine.forget(&connector, &id);
    spawn_read(&state, &acc);
    let links = state.db.connector_links_of(&id).await?;
    let mut v = view(&state, &acc, &links);
    v["syncing"] = json!(true);
    Ok((StatusCode::ACCEPTED, Json(json!({ "account": v }))))
}

/// What an event of this connector says in its `source` to name the account it came from: the
/// connector's id is the key, the account's id the value.
fn from_account(connector: &str, account: &str, link: Option<&str>) -> impl Fn(&Value) -> bool {
    let (connector, account) = (connector.to_string(), account.to_string());
    let link = link.map(str::to_string);
    move |s| {
        s.get(&connector).and_then(Value::as_str) == Some(account.as_str())
            // An event that names the link it came from (`feed`) goes with that link only.
            && link.as_deref().is_none_or(|l| {
                s.get("feed").and_then(Value::as_str).is_none_or(|f| f == l)
            })
    }
}

/// DELETE /api/v1/connectors/{id}/accounts/{account} — removes it and its links. What it brought
/// stays, unless `?entries=trash`: then it goes to the trash.
pub async fn remove_account(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    owned(&state, &uid, &connector, &id).await?;
    state.db.delete_connector_account(&uid, &id).await?;
    state.engine.forget(&connector, &id);
    let trashed = if q.trash() {
        state
            .trash_sourced(&uid, None, from_account(&connector, &id, None))
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}

/// GET /api/v1/connectors/{id}/links
pub async fn links(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(connector): Path<String>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    Ok(Json(
        json!({ "links": state.db.connector_links_of_user(&uid, &connector).await? }),
    ))
}

/// POST /api/v1/connectors/{id}/links — `{ account_id, tile_id, settings }`: an account feeds a tile.
pub async fn add_link(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(connector): Path<String>,
    Json(b): Json<Value>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let text = |k: &str| b.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let acc = owned(&state, &uid, &connector, &text("account_id")).await?;
    let tile = text("tile_id");
    if !state.db.tile_exists(&uid, &tile).await? {
        return Err(Coded::new("tile.unknown", "unknown tile (sync first)").into());
    }
    let settings = clean_settings(&connector, b.get("settings").unwrap_or(&Value::Null))
        .map_err(AppError::BadRequest)?;
    check_link_with(&connector, &acc, &settings).map_err(bad)?;
    // A tile is fed by one of the connectors that exclude each other (forges or calendars).
    for (other, code) in crate::manifest::excluded_by(&connector) {
        if state.db.tile_fed_by(&uid, &tile, other).await? {
            return Err(Coded::new(
                code,
                format!("this tile already follows {other}: unlink it first"),
            )
            .with("connector", other)
            .into());
        }
    }
    // Asking twice for the same thing (a double tap, a retry) is one link, not two feeds of the tile.
    let same = state
        .db
        .connector_links_of_user(&uid, &connector)
        .await?
        .into_iter()
        .find(|l| l.account_id == acc.id && l.tile_id == tile && l.settings == settings);
    if let Some(link) = same {
        return Ok((StatusCode::OK, Json(json!({ "link": link }))));
    }
    let link = state
        .db
        .insert_connector_link(&uid, &acc.id, &connector, &tile, &settings)
        .await?;
    state.engine.forget(&connector, &acc.id);
    spawn_read(&state, &acc);
    Ok((StatusCode::CREATED, Json(json!({ "link": link }))))
}

/// PATCH /api/v1/connectors/{id}/links/{link}/settings — what it brings (the manifest's `settings`).
pub async fn set_link_settings(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
    Json(b): Json<Value>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let settings = clean_settings(&connector, &b).map_err(AppError::BadRequest)?;
    let link = state
        .db
        .connector_link(&uid, &id)
        .await?
        .filter(|l| l.connector == connector)
        .ok_or(AppError::NotFound)?;
    let acc = owned(&state, &uid, &connector, &link.account_id).await?;
    check_link_with(&connector, &acc, &settings).map_err(bad)?;
    state
        .db
        .set_connector_link_settings(&uid, &id, &settings, restarts_on_settings(&connector))
        .await?;
    state.engine.forget(&connector, &acc.id);
    spawn_read(&state, &acc);
    let link = state
        .db
        .connector_link(&uid, &id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(json!({ "link": link })))
}

/// The key of a link's `state` that the core owns: how many times a reimport forgot what the
/// link brought. Readers use it in the ids they make and may read it, never lose it.
pub const EPOCH: &str = "epoch";

/// POST /api/v1/connectors/{id}/links/{link}/reimport — asks the connector to read the whole
/// history of this link again: its `state` gets the next `epoch` (what it brought and was erased
/// for good can come back) and `reset: true` (the connector rebuilds what it brought, then
/// clears the flag). A connector that does not know `reset` just reads again. One whose manifest
/// says `reread` completes what is there instead: it keeps its cursor, so that it still knows what
/// it had read (ADR 0098).
pub async fn reimport_link(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let link = state
        .db
        .connector_link(&uid, &id)
        .await?
        .filter(|l| l.connector == connector)
        .ok_or(AppError::NotFound)?;
    let acc = owned(&state, &uid, &connector, &link.account_id).await?;
    if state.engine.running(&connector, &acc.id) {
        return Err(Coded::new("connector.busy", "a reading is already going on").into());
    }
    let epoch = link.state.get("epoch").and_then(Value::as_i64).unwrap_or(0) + 1;
    let mut next = match link.state {
        Value::Object(state) if crate::manifest::rereads(&connector) => state,
        _ => Map::new(),
    };
    next.insert(EPOCH.into(), json!(epoch));
    next.insert("reset".into(), json!(true));
    state
        .db
        .reset_connector_link(&id, &Value::Object(next))
        .await?;
    state.engine.forget(&connector, &acc.id);
    spawn_read(&state, &acc);
    let links = state.db.connector_links_of(&acc.id).await?;
    let mut v = view(&state, &acc, &links);
    v["syncing"] = json!(true);
    Ok((StatusCode::ACCEPTED, Json(json!({ "account": v }))))
}

/// DELETE /api/v1/connectors/{id}/links/{link} — what it brought stays, unless `?entries=trash`:
/// then what this account brought to the tile goes to the trash.
pub async fn remove_link(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((connector, id)): Path<(String, String)>,
    Query(q): Query<Removal>,
) -> Result<Json<Value>, AppError> {
    known(&connector)?;
    let uid = require_user(&state, &jar).await?;
    let link = state
        .db
        .connector_link(&uid, &id)
        .await?
        .filter(|l| l.connector == connector)
        .ok_or(AppError::NotFound)?;
    state.db.delete_connector_link(&uid, &id).await?;
    let trashed = if q.trash() {
        state
            .trash_sourced(
                &uid,
                Some(&link.tile_id),
                from_account(&connector, &link.account_id, Some(&link.id)),
            )
            .await?
    } else {
        0
    };
    Ok(Json(json!({ "trashed": trashed })))
}

// ---------- storage ----------

const ACCOUNT: &str = "id, user_id, connector, name, settings, secret, state, created_at, last_sync_at, last_error, stats";
const LINK: &str = "id, user_id, account_id, connector, tile_id, settings, state, created_at";

fn json_of(s: Option<String>) -> Value {
    s.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

fn account_from(r: &sqlx::any::AnyRow) -> Result<Account> {
    Ok(Account {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        connector: r.try_get("connector")?,
        name: r.try_get("name")?,
        settings: json_of(r.try_get("settings")?)
            .as_object()
            .cloned()
            .unwrap_or_default(),
        secret: r.try_get("secret")?,
        state: json_of(r.try_get("state")?),
        created_at: r.try_get("created_at")?,
        last_sync_at: r.try_get("last_sync_at")?,
        last_error: r.try_get("last_error")?,
        stats: match json_of(r.try_get("stats")?) {
            Value::Null => None,
            v => Some(v),
        },
    })
}

fn link_from(r: &sqlx::any::AnyRow) -> Result<Link> {
    Ok(Link {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        account_id: r.try_get("account_id")?,
        connector: r.try_get("connector")?,
        tile_id: r.try_get("tile_id")?,
        settings: json_of(r.try_get("settings")?)
            .as_object()
            .cloned()
            .unwrap_or_default(),
        state: json_of(r.try_get("state")?),
        created_at: r.try_get("created_at")?,
    })
}

impl Db {
    pub async fn connector_account_ids(&self, connector: &str) -> Result<Vec<String>> {
        Ok(
            sqlx::query("SELECT id FROM connector_account WHERE connector = $1")
                .bind(connector)
                .fetch_all(&self.pool)
                .await?
                .iter()
                .map(|r| r.get::<String, _>("id"))
                .collect(),
        )
    }

    pub async fn connector_account_by_id(&self, id: &str) -> Result<Option<Account>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {ACCOUNT} FROM connector_account WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(account_from)
        .transpose()
    }

    pub async fn connector_account(&self, user_id: &str, id: &str) -> Result<Option<Account>> {
        Ok(self
            .connector_account_by_id(id)
            .await?
            .filter(|a| a.user_id == user_id))
    }

    pub async fn connector_accounts_of(
        &self,
        user_id: &str,
        connector: &str,
    ) -> Result<Vec<Account>> {
        sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {ACCOUNT} FROM connector_account WHERE user_id = $1 AND connector = $2 ORDER BY created_at")))
        .bind(user_id)
        .bind(connector)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(account_from)
        .collect()
    }

    pub async fn insert_connector_account(
        &self,
        user_id: &str,
        connector: &str,
        name: &str,
        settings: &Map<String, Value>,
        sealed: Option<&str>,
    ) -> Result<Account> {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO connector_account (id, user_id, connector, name, settings, secret, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)")
            .bind(&id)
            .bind(user_id)
            .bind(connector)
            .bind(name)
            .bind(Value::Object(settings.clone()).to_string())
            .bind(sealed)
            .bind(now())
            .execute(&self.pool)
            .await?;
        self.connector_account_by_id(&id)
            .await?
            .ok_or_else(|| anyhow!("account not saved"))
    }

    /// What a new check of an account says, with its secrets. The last error is about the old ones.
    async fn set_connector_account(
        &self,
        user_id: &str,
        id: &str,
        now: &Checked,
        sealed: Option<&str>,
    ) -> Result<()> {
        sqlx::query("UPDATE connector_account SET name = $1, settings = $2, secret = $3, last_error = NULL WHERE user_id = $4 AND id = $5")
            .bind(&now.name)
            .bind(Value::Object(now.settings.clone()).to_string())
            .bind(sealed)
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn delete_connector_account(&self, user_id: &str, id: &str) -> Result<bool> {
        // Its links and readings go with it (also by the foreign key; explicit for the engines that skip it).
        sqlx::query("DELETE FROM connector_reading WHERE user_id = $1 AND account_id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        sqlx::query("DELETE FROM connector_link WHERE user_id = $1 AND account_id = $2")
            .bind(user_id)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(
            sqlx::query("DELETE FROM connector_account WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    /// Keeps how a reading went: the error (coded JSON, see `error::describe`) or the figures.
    pub async fn connector_account_synced(
        &self,
        id: &str,
        error: Option<&str>,
        stats: Option<&Value>,
    ) -> Result<()> {
        sqlx::query("UPDATE connector_account SET last_sync_at = $1, last_error = $2, stats = COALESCE($3, stats) WHERE id = $4")
            .bind(now())
            .bind(error)
            .bind(stats.map(Value::to_string))
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Notes a reading and forgets the old ones (beyond the last `KEEP_READINGS`, or `KEEP_DAYS` old).
    pub async fn add_connector_reading(
        &self,
        acc: &Account,
        duration_ms: i64,
        error: Option<&str>,
        added: i64,
        details: &Value,
    ) -> Result<()> {
        let at = now();
        sqlx::query("INSERT INTO connector_reading (id, user_id, account_id, at, duration_ms, ok, added, error, details) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)")
            .bind(uuid::Uuid::now_v7().to_string())
            .bind(&acc.user_id)
            .bind(&acc.id)
            .bind(&at)
            .bind(duration_ms)
            .bind(i64::from(error.is_none()))
            .bind(added)
            .bind(error)
            .bind(details.to_string())
            .execute(&self.pool)
            .await?;
        let limit = (chrono::Utc::now() - chrono::Duration::days(KEEP_DAYS))
            .format("%Y-%m-%dT%H:%M:%S")
            .to_string();
        sqlx::query("DELETE FROM connector_reading WHERE account_id = $1 AND (at < $2 OR id NOT IN (SELECT id FROM connector_reading WHERE account_id = $1 ORDER BY at DESC, id DESC LIMIT $3))")
            .bind(&acc.id)
            .bind(limit)
            .bind(KEEP_READINGS)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The kept readings of an account, newest first.
    pub async fn connector_readings(
        &self,
        user_id: &str,
        account_id: &str,
    ) -> Result<Vec<Reading>> {
        sqlx::query("SELECT id, at, duration_ms, ok, added, error, details FROM connector_reading WHERE user_id = $1 AND account_id = $2 ORDER BY at DESC, id DESC")
            .bind(user_id)
            .bind(account_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| {
                Ok(Reading {
                    id: r.try_get("id")?,
                    at: r.try_get("at")?,
                    duration_ms: r.try_get::<i64, _>("duration_ms")?,
                    ok: r.try_get::<i64, _>("ok")? != 0,
                    added: r.try_get::<i64, _>("added")?,
                    error: r.try_get("error")?,
                    details: json_of(r.try_get("details")?),
                })
            })
            .collect()
    }

    pub async fn connector_links_of(&self, account_id: &str) -> Result<Vec<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {LINK} FROM connector_link WHERE account_id = $1 ORDER BY created_at"
        )))
        .bind(account_id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(link_from)
        .collect()
    }

    pub async fn connector_links_of_user(
        &self,
        user_id: &str,
        connector: &str,
    ) -> Result<Vec<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {LINK} FROM connector_link WHERE user_id = $1 AND connector = $2 ORDER BY created_at")))
        .bind(user_id)
        .bind(connector)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(link_from)
        .collect()
    }

    pub async fn connector_link(&self, user_id: &str, id: &str) -> Result<Option<Link>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {LINK} FROM connector_link WHERE user_id = $1 AND id = $2"
        )))
        .bind(user_id)
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(link_from)
        .transpose()
    }

    pub async fn insert_connector_link(
        &self,
        user_id: &str,
        account_id: &str,
        connector: &str,
        tile_id: &str,
        settings: &Map<String, Value>,
    ) -> Result<Link> {
        let id = uuid::Uuid::now_v7().to_string();
        sqlx::query("INSERT INTO connector_link (id, user_id, account_id, connector, tile_id, settings, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)")
            .bind(&id)
            .bind(user_id)
            .bind(account_id)
            .bind(connector)
            .bind(tile_id)
            .bind(Value::Object(settings.clone()).to_string())
            .bind(now())
            .execute(&self.pool)
            .await?;
        self.connector_link(user_id, &id)
            .await?
            .ok_or_else(|| anyhow!("link not saved"))
    }

    /// Changes what a link brings. With `restart` its cursor starts over, except the `epoch`, which
    /// says what was forgotten by a reimport.
    pub async fn set_connector_link_settings(
        &self,
        user_id: &str,
        id: &str,
        settings: &Map<String, Value>,
        restart: bool,
    ) -> Result<bool> {
        let Some(link) = self.connector_link(user_id, id).await? else {
            return Ok(false);
        };
        let state = if restart {
            link.state
                .get("epoch")
                .and_then(Value::as_i64)
                .map(|e| json!({ "epoch": e }))
        } else if link.state.is_null() {
            None
        } else {
            Some(link.state)
        };
        Ok(sqlx::query(
            "UPDATE connector_link SET settings = $1, state = $2 WHERE user_id = $3 AND id = $4",
        )
        .bind(Value::Object(settings.clone()).to_string())
        .bind(state.map(|s| s.to_string()))
        .bind(user_id)
        .bind(id)
        .execute(&self.pool)
        .await?
        .rows_affected()
            > 0)
    }

    /// A reimport: the whole history again, under the next epoch.
    async fn reset_connector_link(&self, id: &str, next: &Value) -> Result<()> {
        sqlx::query("UPDATE connector_link SET state = $1 WHERE id = $2")
            .bind(next.to_string())
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Whether a link is still the one that was read: same tile, same settings, same epoch. A
    /// reading asks before it writes events: a tile may be merged, or a setting changed, while the
    /// service answers. Another reading then follows (ADR 0069).
    pub async fn link_unchanged(&self, link: &Link) -> Result<bool> {
        let now = self.connector_link(&link.user_id, &link.id).await?;
        let epoch = |l: &Link| l.state.get(EPOCH).and_then(Value::as_i64).unwrap_or(0);
        Ok(now.is_some_and(|n| {
            n.tile_id == link.tile_id && n.settings == link.settings && epoch(&n) == epoch(link)
        }))
    }

    /// What the connector keeps for a link between two readings. Nothing is written (`false`) when
    /// the link is not the one that was read any more ([`Db::link_unchanged`]): the cursor of a
    /// reading that began before a change says nothing about the link after it. The `epoch` the
    /// core wrote stays unless the reader sets it itself (ADR 0042).
    pub async fn save_connector_link_state(&self, link: &Link, state: &Value) -> Result<bool> {
        if !self.link_unchanged(link).await? {
            return Ok(false);
        }
        let mut state = state.clone();
        if let (Some(obj), Some(e)) = (state.as_object_mut(), link.state.get(EPOCH)) {
            obj.entry(EPOCH).or_insert(e.clone());
        }
        // The tile and the settings once more, in the same statement as the write.
        let settings: Option<String> =
            sqlx::query_scalar("SELECT settings FROM connector_link WHERE id = $1")
                .bind(&link.id)
                .fetch_optional(&self.pool)
                .await?;
        let Some(settings) = settings.filter(|s| {
            serde_json::from_str::<Value>(s).ok() == Some(Value::Object(link.settings.clone()))
        }) else {
            return Ok(false);
        };
        Ok(sqlx::query(
            "UPDATE connector_link SET state = $1 WHERE id = $2 AND settings = $3 AND tile_id = $4",
        )
        .bind(state.to_string())
        .bind(&link.id)
        .bind(settings)
        .bind(&link.tile_id)
        .execute(&self.pool)
        .await?
        .rows_affected()
            > 0)
    }

    pub async fn delete_connector_link(&self, user_id: &str, id: &str) -> Result<bool> {
        Ok(
            sqlx::query("DELETE FROM connector_link WHERE user_id = $1 AND id = $2")
                .bind(user_id)
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }
}
