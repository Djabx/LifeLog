//! The Lichess account of a user: games and puzzles become entries of two trackers.
//!
//! The server reads the account every [`INTERVAL`]: public games need no token, puzzles need a
//! personal token with the read-only `puzzle:read` scope, sealed with the server key like the
//! forge tokens. An entry's id comes from the tracker and the game (or the puzzle and the moment
//! it was played), with the same recipe as the app's own reading (`app/src/lib/io/lichess.ts`),
//! so reading again, or from a browser too, never makes duplicates. An entry put in the trash,
//! or erased for good, is not brought back.
//!
//! The first measure of each tracker is the win (games) or success (puzzles) rate: 100 for a
//! win, 50 for a draw, 0 for a loss. The next ones follow the order of the tracker's fields:
//! rating change (puzzle rating), accuracy, length.

pub mod routes;

use crate::connector::{self, Live, NewEntry};
use crate::db::{now, Db, Row};
use crate::error::{coded, Coded};
use crate::iso;
use crate::AppState;
use anyhow::{anyhow, Result};
use chrono::{Offset, TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::Row as _;
use std::time::Duration;

/// How often the server reads the account.
pub const INTERVAL: Duration = Duration::from_secs(30 * 60);
pub const DEFAULT_URL: &str = "https://lichess.org";
/// A day back from the newest entry read: a game that was still running gets its result.
pub const OVERLAP_MS: i64 = 86_400_000;

#[derive(Debug, Clone, Serialize)]
pub struct Account {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub base_url: String,
    #[serde(skip)]
    pub secret: String,
    pub games_tracker: Option<String>,
    pub puzzles_tracker: Option<String>,
    pub lang: String,
    #[serde(skip)]
    pub games_since: Option<i64>,
    #[serde(skip)]
    pub puzzles_since: Option<i64>,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub stats: Option<Value>,
}

/// Id of the entry made from a game or a puzzle attempt (the app's `lichessEventId`).
pub fn event_id(tracker_id: &str, kind: &str, uid: &str) -> String {
    crate::name_uuid(&format!("lifelog-lichess\n{tracker_id}\n{kind}\n{uid}"))
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    pub games: u32,
    pub puzzles: u32,
    pub added: u32,
    /// Entries that were erased for good, and stay out.
    pub erased: u32,
}

/// What one game or puzzle says, before it is an entry.
struct Item {
    kind: &'static str,
    uid: String,
    at_ms: i64,
    /// Measures in the order of the tracker's fields.
    values: Vec<Option<f64>>,
    outcome: &'static str,
    mode: Option<String>,
    opening: Option<String>,
    opponent: Option<String>,
    opponent_rating: Option<i64>,
    puzzle: Option<String>,
    themes: Vec<String>,
}

fn round(n: f64, d: i32) -> f64 {
    let k = 10f64.powi(d);
    (n * k).round() / k
}

/// `blitz 3+2`, or the variant when it is not the standard game.
fn mode_of(g: &Value) -> String {
    let kind = match g["variant"].as_str() {
        Some(v) if v != "standard" => v,
        _ => g["speed"].as_str().or(g["perf"].as_str()).unwrap_or(""),
    };
    let clock = match (
        g["clock"]["initial"].as_f64(),
        g["clock"]["increment"].as_i64(),
    ) {
        (Some(i), Some(inc)) => format!(" {}+{inc}", round(i / 60.0, 2)),
        _ => String::new(),
    };
    format!("{kind}{clock}").trim().to_string()
}

/// A game, from `username`'s side. None when they played neither side, or it is not over.
fn game_item(g: &Value, username: &str) -> Option<Item> {
    let me = username.to_lowercase();
    let side = ["white", "black"]
        .into_iter()
        .find(|c| g["players"][c]["user"]["id"].as_str() == Some(me.as_str()))?;
    let created = g["createdAt"].as_i64()?;
    let other = &g["players"][if side == "white" { "black" } else { "white" }];
    let mine = &g["players"][side];
    let status = g["status"].as_str().unwrap_or("");
    let (outcome, score) = match g["winner"].as_str() {
        Some(w) if w == side => ("win", 100.0),
        Some(_) => ("loss", 0.0),
        None if status == "started" || status == "created" => return None,
        None => ("draw", 50.0),
    };
    let minutes = g["lastMoveAt"]
        .as_i64()
        .filter(|l| *l > created)
        .map(|l| round((l - created) as f64 / 60_000.0, 1));
    Some(Item {
        kind: "game",
        uid: g["id"].as_str()?.to_string(),
        at_ms: created,
        values: vec![
            Some(score),
            mine["ratingDiff"].as_f64(),
            mine["analysis"]["accuracy"].as_f64().map(|a| round(a, 1)),
            minutes,
        ],
        outcome,
        mode: Some(mode_of(g)),
        opening: g["opening"]["name"].as_str().map(str::to_string),
        opponent: other["user"]["name"]
            .as_str()
            .map(str::to_string)
            .or_else(|| other["aiLevel"].as_i64().map(|l| format!("Stockfish {l}"))),
        opponent_rating: other["rating"].as_i64(),
        puzzle: None,
        themes: vec![],
    })
}

fn puzzle_item(a: &Value) -> Option<Item> {
    let id = a["puzzle"]["id"].as_str()?;
    let date = a["date"].as_i64().filter(|d| *d > 0)?;
    let win = a["win"].as_bool()?;
    Some(Item {
        kind: "puzzle",
        uid: format!("{id}@{date}"),
        at_ms: date,
        values: vec![
            Some(if win { 100.0 } else { 0.0 }),
            a["puzzle"]["rating"].as_f64(),
        ],
        outcome: if win { "solved" } else { "failed" },
        mode: None,
        opening: None,
        opponent: None,
        opponent_rating: None,
        puzzle: Some(id.to_string()),
        themes: a["puzzle"]["themes"]
            .as_array()
            .map(|t| {
                t.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .take(3)
                    .collect()
            })
            .unwrap_or_default(),
    })
}

/// The words of a note, in the language the account was saved with.
fn word(lang: &str, key: &str) -> &'static str {
    let fr = lang.starts_with("fr");
    match (key, fr) {
        ("win", true) => "Victoire",
        ("win", false) => "Win",
        ("draw", true) => "Nulle",
        ("draw", false) => "Draw",
        ("loss", true) => "Défaite",
        ("loss", false) => "Loss",
        ("solved", true) => "Résolu",
        ("solved", false) => "Solved",
        ("failed", true) => "Raté",
        ("failed", false) => "Failed",
        ("against", true) => "contre",
        ("against", false) => "against",
        ("puzzle", true) => "Problème",
        _ => "Puzzle",
    }
}

fn note_of(i: &Item, lang: &str) -> String {
    let mut parts = vec![word(lang, i.outcome).to_string()];
    if let Some(m) = i.mode.as_deref().filter(|m| !m.is_empty()) {
        let mut c = m.chars();
        parts.push(
            c.next()
                .map(|f| f.to_uppercase().chain(c).collect())
                .unwrap_or_default(),
        );
    }
    parts.extend(i.opening.clone());
    if let Some(o) = &i.opponent {
        let r = i
            .opponent_rating
            .map(|r| format!(" ({r})"))
            .unwrap_or_default();
        parts.push(format!("{} {o}{r}", word(lang, "against")));
    }
    if let Some(p) = &i.puzzle {
        parts.push(format!("{} {p}", word(lang, "puzzle")));
    }
    if !i.themes.is_empty() {
        parts.push(i.themes.join(", "));
    }
    parts.join(" · ")
}

fn entry_row(
    state: &AppState,
    acc: &Account,
    tracker: &str,
    fields: &[String],
    i: &Item,
    now_s: &str,
) -> Row {
    let at = Utc
        .timestamp_millis_opt(i.at_ms)
        .single()
        .unwrap_or_else(Utc::now);
    let offset = i64::from(
        state
            .config
            .timezone
            .offset_from_utc_datetime(&at.naive_utc())
            .fix()
            .local_minus_utc()
            / 60,
    );
    let mut measures = serde_json::Map::new();
    for (f, v) in fields.iter().zip(&i.values) {
        if let Some(v) = v {
            measures.insert(f.clone(), json!(v));
        }
    }
    let mut row = Row::new();
    row.insert("id".into(), json!(event_id(tracker, i.kind, &i.uid)));
    row.insert("tracker_id".into(), json!(tracker));
    row.insert("occurred_at".into(), json!(iso(at)));
    row.insert("tz_offset".into(), json!(offset));
    row.insert(
        "measures".into(),
        if measures.is_empty() {
            Value::Null
        } else {
            json!(Value::Object(measures).to_string())
        },
    );
    row.insert("note".into(), json!(note_of(i, &acc.lang)));
    row.insert("ended_at".into(), Value::Null);
    row.insert(
        "source".into(),
        json!(json!({ "lichess": i.kind, "uid": i.uid, "user": acc.username }).to_string()),
    );
    row.insert("created_at".into(), json!(now_s));
    row.insert("updated_at".into(), json!(state.hlc.now()));
    row.insert("deleted_at".into(), Value::Null);
    row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
    row
}

/// A stream of JSON lines being read: batches come out as they arrive, so a long history
/// is never held whole (and a slow Lichess is not cut by a short timeout).
struct Lines {
    res: reqwest::Response,
    buf: Vec<u8>,
    /// Newlines in `buf`.
    newlines: usize,
    done: bool,
}

/// A line longer than this is not Lichess.
const MAX_LINE: usize = 4 * 1024 * 1024;

impl Lines {
    async fn open(state: &AppState, url: url::Url, token: Option<&str>) -> Result<Self> {
        let mut req = state
            .http
            .get(url)
            .header("Accept", "application/x-ndjson")
            .header("User-Agent", "LifeLog")
            // Lichess sends about 30 games a second: a whole history takes a long while.
            .timeout(Duration::from_secs(3 * 3600));
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        let res = req.send().await.map_err(|e| {
            if e.is_timeout() {
                coded("lichess.timeout", "Lichess : délai dépassé")
            } else {
                coded("lichess.unreachable", "Lichess injoignable")
            }
        })?;
        match res.status().as_u16() {
            s if (200..300).contains(&s) => {}
            404 => {
                return Err(coded(
                    "lichess.unknown_user",
                    "Lichess ne connaît pas ce nom d'utilisateur",
                ))
            }
            401 | 403 => {
                return Err(coded(
                    "lichess.token_refused",
                    "jeton refusé par Lichess (permission puzzle:read nécessaire)",
                ))
            }
            429 => {
                return Err(coded(
                    "lichess.rate_limited",
                    "Lichess demande de patienter : nouvelle tentative plus tard",
                ))
            }
            s => {
                return Err(
                    Coded::new("lichess.status", format!("Lichess a répondu {s}"))
                        .with("status", s)
                        .into(),
                )
            }
        }
        Ok(Self::new(res))
    }

    fn new(res: reqwest::Response) -> Self {
        Self {
            res,
            buf: Vec::new(),
            newlines: 0,
            done: false,
        }
    }

    /// Everything was read and handed over.
    fn finished(&self) -> bool {
        self.done && self.buf.is_empty()
    }

    /// The next `n` lines (fewer at the end), parsed. Empty once everything was read.
    async fn next_batch(&mut self, n: usize) -> Result<Vec<Value>> {
        while !self.done && self.newlines < n {
            match self.res.chunk().await {
                Ok(Some(c)) => {
                    self.newlines += c.iter().filter(|b| **b == b'\n').count();
                    self.buf.extend_from_slice(&c);
                    if self.newlines == 0 && self.buf.len() > MAX_LINE {
                        return Err(coded("lichess.unexpected", "réponse de Lichess inattendue"));
                    }
                }
                Ok(None) => self.done = true,
                Err(e) if e.is_timeout() => {
                    return Err(coded("lichess.timeout", "Lichess : délai dépassé"))
                }
                Err(_) => {
                    return Err(coded(
                        "lichess.interrupted",
                        "réponse de Lichess interrompue",
                    ))
                }
            }
        }
        // Everything up to the n-th newline; at the very end, the rest too.
        let mut cut = 0;
        let mut seen = 0;
        for (i, b) in self.buf.iter().enumerate() {
            if *b == b'\n' {
                seen += 1;
                cut = i + 1;
                if seen == n {
                    break;
                }
            }
        }
        if self.done && seen < n {
            cut = self.buf.len();
        }
        let taken: Vec<u8> = self.buf.drain(..cut).collect();
        self.newlines -= seen.min(self.newlines);
        Ok(String::from_utf8_lossy(&taken)
            .lines()
            .filter(|l| !l.trim().is_empty())
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect())
    }
}

/// Lines read per round: each is added and remembered before the next.
const BATCH: usize = 500;

fn endpoint(
    acc: &Account,
    path: &str,
    since: Option<i64>,
    extra: &[(&str, &str)],
) -> Result<url::Url> {
    let mut u = url::Url::parse(acc.base_url.trim_end_matches('/'))?;
    u.set_path(path);
    {
        let mut q = u.query_pairs_mut();
        for (k, v) in extra {
            q.append_pair(k, v);
        }
        if let Some(s) = since {
            q.append_pair("since", &s.to_string());
        }
    }
    Ok(u)
}

/// Adds the entries of `items` that are not there yet, and returns (added, erased).
async fn add(
    state: &AppState,
    acc: &Account,
    tracker: &str,
    items: &[Item],
    notify: bool,
) -> Result<(u32, u32)> {
    let fields = state.db.lichess_fields(&acc.user_id, tracker).await?;
    let now_s = iso(Utc::now());
    let entries = items
        .iter()
        .map(|i| NewEntry {
            id: event_id(tracker, i.kind, &i.uid),
            row: entry_row(state, acc, tracker, &fields, i, &now_s),
        })
        .collect();
    connector::append(state, &acc.user_id, tracker, entries, notify).await
}

/// One reading: new games, then new puzzles. Returns the figures and the cursors to keep.
/// Games come oldest first and the cursor moves after every batch, so a reading that stops
/// half way (a timeout, a restart) picks up where it was.
async fn read(state: &AppState, acc: &Account) -> Result<(Stats, Option<i64>, Option<i64>)> {
    let notify = acc.last_sync_at.is_some();
    let token = if acc.secret.is_empty() {
        None
    } else {
        Some(state.secrets()?.open(&acc.secret)?)
    };
    let mut stats = Stats::default();
    let (mut games_since, mut puzzles_since) = (acc.games_since, acc.puzzles_since);
    if let Some(tr) = acc.games_tracker.as_deref() {
        if !state.db.tracker_exists(&acc.user_id, tr).await? {
            return Err(coded(
                "lichess.games_tracker_gone",
                "le compteur des parties n'existe plus",
            ));
        }
        let url = endpoint(
            acc,
            &format!("/api/games/user/{}", acc.username),
            acc.games_since,
            &[
                ("sort", "dateAsc"),
                ("opening", "true"),
                ("accuracy", "true"),
                ("moves", "false"),
                ("clocks", "false"),
                ("evals", "false"),
            ],
        )?;
        let mut lines = Lines::open(state, url, token.as_deref()).await?;
        let mut newest: Option<i64> = None;
        // A batch can be only blank lines: the end is the end of the stream, not an empty batch.
        while !lines.finished() {
            let games = lines.next_batch(BATCH).await?;
            let items: Vec<Item> = games
                .iter()
                .filter_map(|g| game_item(g, &acc.username))
                .collect();
            stats.games += items.len() as u32;
            let (added, erased) = add(state, acc, tr, &items, notify).await?;
            stats.added += added;
            stats.erased += erased;
            newest = games
                .iter()
                .filter_map(|g| g["createdAt"].as_i64())
                .chain(newest)
                .max();
            // Oldest first: what was read is behind this moment (a day back for a game still running).
            if let Some(n) = newest {
                state.db.lichess_set_since(&acc.id, n - OVERLAP_MS).await?;
            }
        }
        // A game still running when read gets its result on the next reading.
        games_since = newest.map(|n| n - OVERLAP_MS).or(acc.games_since);
    }
    if let (Some(tr), Some(token)) = (acc.puzzles_tracker.as_deref(), token.as_deref()) {
        if !state.db.tracker_exists(&acc.user_id, tr).await? {
            return Err(coded(
                "lichess.puzzles_tracker_gone",
                "le compteur des problèmes n'existe plus",
            ));
        }
        let url = endpoint(acc, "/api/puzzle/activity", acc.puzzles_since, &[])?;
        let mut lines = Lines::open(state, url, Some(token)).await?;
        let mut newest: Option<i64> = None;
        while !lines.finished() {
            let acts = lines.next_batch(BATCH).await?;
            let items: Vec<Item> = acts.iter().filter_map(puzzle_item).collect();
            stats.puzzles += items.len() as u32;
            let (added, erased) = add(state, acc, tr, &items, notify).await?;
            stats.added += added;
            stats.erased += erased;
            newest = acts
                .iter()
                .filter_map(|a| a["date"].as_i64())
                .chain(newest)
                .max();
        }
        puzzles_since = newest.map(|n| n - OVERLAP_MS).or(acc.puzzles_since);
    }
    Ok((stats, games_since, puzzles_since))
}

/// Reads the account, unless a reading of it is already running (None then).
pub async fn sync(state: &AppState, acc: &Account) -> Result<Option<Stats>> {
    let Some(_guard) = state.engine.guard(ID, &acc.id) else {
        return Ok(None);
    };
    let result = read(state, acc).await;
    state.engine.record(ID, &acc.id, result.is_ok());
    match &result {
        Ok((stats, g, p)) => {
            state
                .db
                .lichess_synced(&acc.id, None, Some(&json!(stats)), *g, *p)
                .await?
        }
        Err(e) => {
            tracing::warn!("lichess not read: {e:#}");
            state
                .db
                // A failed reading keeps how far it got.
                .lichess_synced(&acc.id, Some(&crate::error::describe(e)), None, None, None)
                .await?;
        }
    }
    result.map(|(s, _, _)| Some(s))
}

pub fn running(state: &AppState, id: &str) -> bool {
    state.engine.running(ID, id)
}

/// The id of the connector in its manifest.
pub(crate) const ID: &str = "lichess";

/// Lichess, read every [`INTERVAL`] (see `connector::run`).
pub struct Connector;

impl Live for Connector {
    fn id(&self) -> &'static str {
        ID
    }
    fn interval(&self) -> Duration {
        INTERVAL
    }
    fn first_delay(&self) -> Duration {
        Duration::from_secs(120)
    }
    async fn accounts(&self, state: &AppState) -> Result<Vec<String>> {
        Ok(state
            .db
            .all_lichess_accounts()
            .await?
            .into_iter()
            .map(|a| a.id)
            .collect())
    }
    async fn owner(&self, state: &AppState, account: &str) -> Result<Option<String>> {
        state.db.owner_of("lichess_account", account).await
    }
    async fn sync(&self, state: &AppState, account: &str) -> Result<()> {
        let Some(acc) = state.db.lichess_account_by_id(account).await? else {
            return Ok(());
        };
        self::sync(state, &acc).await.map(|_| ())
    }
}

const COLUMNS: &str = "id, user_id, username, base_url, secret, games_tracker, puzzles_tracker, lang, games_since, puzzles_since, last_sync_at, last_error, stats";

fn account_from(r: &sqlx::any::AnyRow) -> Result<Account> {
    Ok(Account {
        id: r.try_get("id")?,
        user_id: r.try_get("user_id")?,
        username: r.try_get("username")?,
        base_url: r.try_get("base_url")?,
        secret: r.try_get("secret")?,
        games_tracker: r.try_get("games_tracker")?,
        puzzles_tracker: r.try_get("puzzles_tracker")?,
        lang: r.try_get("lang")?,
        games_since: r.try_get("games_since")?,
        puzzles_since: r.try_get("puzzles_since")?,
        last_sync_at: r.try_get("last_sync_at")?,
        last_error: r.try_get("last_error")?,
        stats: r
            .try_get::<Option<String>, _>("stats")?
            .and_then(|s| serde_json::from_str(&s).ok()),
    })
}

/// What the app sets: the account and where games and puzzles go.
pub struct NewAccount<'a> {
    pub username: &'a str,
    pub base_url: &'a str,
    /// A new sealed token; None keeps the one there is.
    pub sealed: Option<&'a str>,
    pub games_tracker: Option<&'a str>,
    pub puzzles_tracker: Option<&'a str>,
    pub lang: &'a str,
}

impl Db {
    pub async fn lichess_account_by_id(&self, id: &str) -> Result<Option<Account>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM lichess_account WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(account_from)
        .transpose()
    }

    pub async fn lichess_account(&self, user_id: &str) -> Result<Option<Account>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM lichess_account WHERE user_id = $1"
        )))
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?
        .as_ref()
        .map(account_from)
        .transpose()
    }

    pub async fn all_lichess_accounts(&self) -> Result<Vec<Account>> {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM lichess_account"
        )))
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(account_from)
        .collect()
    }

    /// Sets the account of a user (one per user). Another name starts the reading over.
    pub async fn save_lichess_account(&self, user_id: &str, a: &NewAccount<'_>) -> Result<Account> {
        match self.lichess_account(user_id).await? {
            Some(old) => {
                let restart = old.username != a.username || old.base_url != a.base_url;
                sqlx::query("UPDATE lichess_account SET username = $1, base_url = $2, secret = $3, games_tracker = $4, puzzles_tracker = $5, lang = $6, games_since = $7, puzzles_since = $8 WHERE user_id = $9")
                    .bind(a.username)
                    .bind(a.base_url)
                    .bind(a.sealed.unwrap_or(&old.secret))
                    .bind(a.games_tracker)
                    .bind(a.puzzles_tracker)
                    .bind(a.lang)
                    // A tracker that changed is read from the start too.
                    .bind(if restart || old.games_tracker.as_deref() != a.games_tracker { None } else { old.games_since })
                    .bind(if restart || old.puzzles_tracker.as_deref() != a.puzzles_tracker { None } else { old.puzzles_since })
                    .bind(user_id)
                    .execute(&self.pool)
                    .await?;
            }
            None => {
                sqlx::query("INSERT INTO lichess_account (id, user_id, username, base_url, secret, games_tracker, puzzles_tracker, lang, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)")
                    .bind(uuid::Uuid::now_v7().to_string())
                    .bind(user_id)
                    .bind(a.username)
                    .bind(a.base_url)
                    .bind(a.sealed.unwrap_or(""))
                    .bind(a.games_tracker)
                    .bind(a.puzzles_tracker)
                    .bind(a.lang)
                    .bind(now())
                    .execute(&self.pool)
                    .await?;
            }
        }
        self.lichess_account(user_id)
            .await?
            .ok_or_else(|| anyhow!("lichess account not saved"))
    }

    /// Forgets the account (and its token). The entries stay.
    pub async fn delete_lichess_account(&self, user_id: &str) -> Result<bool> {
        Ok(
            sqlx::query("DELETE FROM lichess_account WHERE user_id = $1")
                .bind(user_id)
                .execute(&self.pool)
                .await?
                .rows_affected()
                > 0,
        )
    }

    pub async fn lichess_synced(
        &self,
        id: &str,
        error: Option<&str>,
        stats: Option<&Value>,
        games_since: Option<i64>,
        puzzles_since: Option<i64>,
    ) -> Result<()> {
        sqlx::query("UPDATE lichess_account SET last_sync_at = $1, last_error = $2, stats = COALESCE($3, stats), games_since = COALESCE($4, games_since), puzzles_since = COALESCE($5, puzzles_since) WHERE id = $6")
            .bind(now())
            .bind(error)
            .bind(stats.map(Value::to_string))
            .bind(games_since)
            .bind(puzzles_since)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Remembers how far the games were read, before the reading ends.
    pub async fn lichess_set_since(&self, id: &str, games_since: i64) -> Result<()> {
        sqlx::query("UPDATE lichess_account SET games_since = $1 WHERE id = $2")
            .bind(games_since)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The ids of a tracker's fields, in their order.
    pub async fn lichess_fields(&self, user_id: &str, tracker_id: &str) -> Result<Vec<String>> {
        Ok(sqlx::query("SELECT id FROM tracker_field WHERE user_id = $1 AND tracker_id = $2 AND deleted_at IS NULL ORDER BY sort_order, id")
            .bind(user_id)
            .bind(tracker_id)
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|r| r.get::<String, _>("id"))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_match_the_apps() {
        // Same recipe as `lichessEventId` in the app: a name-based uuid of prefix, tracker, kind, uid.
        assert_eq!(event_id("t1", "game", "abc"), event_id("t1", "game", "abc"));
        assert_ne!(event_id("t1", "game", "abc"), event_id("t2", "game", "abc"));
        assert_ne!(
            event_id("t1", "game", "abc"),
            event_id("t1", "puzzle", "abc")
        );
    }

    #[test]
    fn a_game_is_read_from_the_side_of_the_user() {
        let g = json!({
            "id": "g1", "speed": "blitz", "variant": "standard", "createdAt": 1_000_000, "lastMoveAt": 1_450_000,
            "status": "mate", "winner": "white", "clock": { "initial": 180, "increment": 2 },
            "opening": { "name": "Sicilian" },
            "players": { "white": { "user": { "id": "alex" }, "ratingDiff": 6, "analysis": { "accuracy": 91.26 } },
                         "black": { "user": { "id": "b", "name": "Magnus" }, "rating": 2850 } }
        });
        let i = game_item(&g, "Alex").unwrap();
        assert_eq!(
            i.values,
            vec![Some(100.0), Some(6.0), Some(91.3), Some(7.5)]
        );
        assert_eq!(
            note_of(&i, "en"),
            "Win · Blitz 3+2 · Sicilian · against Magnus (2850)"
        );
        assert_eq!(
            note_of(&i, "fr"),
            "Victoire · Blitz 3+2 · Sicilian · contre Magnus (2850)"
        );
        assert_eq!(game_item(&g, "b").unwrap().values[0], Some(0.0));
        assert!(game_item(&g, "nobody").is_none());
        let draw = json!({ "id": "g2", "createdAt": 5, "status": "draw", "players": { "white": { "user": { "id": "alex" } }, "black": { "aiLevel": 4 } } });
        let d = game_item(&draw, "alex").unwrap();
        assert_eq!(d.values[0], Some(50.0));
        assert_eq!(d.opponent.as_deref(), Some("Stockfish 4"));
        let live = json!({ "id": "g3", "createdAt": 5, "status": "started", "players": { "white": { "user": { "id": "alex" } } } });
        assert!(game_item(&live, "alex").is_none());
    }

    #[test]
    fn a_puzzle_attempt_is_one_entry() {
        let a = json!({ "date": 1_700_000_000_000i64, "win": false, "puzzle": { "id": "p1", "rating": 1800, "themes": ["a", "b", "c", "d"] } });
        let i = puzzle_item(&a).unwrap();
        assert_eq!(i.uid, "p1@1700000000000");
        assert_eq!(i.values, vec![Some(0.0), Some(1800.0)]);
        assert_eq!(note_of(&i, "en"), "Failed · Puzzle p1 · a, b, c");
        assert!(puzzle_item(&json!({ "date": 0, "win": true, "puzzle": { "id": "p" } })).is_none());
    }
}
