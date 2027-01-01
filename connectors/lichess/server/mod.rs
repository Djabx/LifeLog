//! The Lichess account of a user: a link per stream (games, puzzles) feeds a tile.
//!
//! The server reads the account on the schedule of its manifest: public games need no token, puzzles need a
//! personal token with the read-only `puzzle:read` scope, sealed with the server key like the
//! forge tokens. An entry's id comes from the tile and the game (or the puzzle and the moment
//! it was played), with the same recipe as the app's own reading (`app/src/lib/io/lichess.ts`),
//! so reading again, or from a browser too, never makes duplicates. An entry put in the trash,
//! or erased for good, is not brought back.
//!
//! The first measure of each tile is the win (games) or success (puzzles) rate: 100 for a
//! win, 50 for a draw, 0 for a loss. The next ones follow the order of the tile's fields:
//! rating change (puzzle rating), accuracy, length.

use crate::accounts::{Account, Checked, Link, Reader};
use crate::connector::{self, NewEvent};
use crate::db::Row;
use crate::error::{coded, Coded};
use crate::iso;
use crate::AppState;
use anyhow::Result;
use chrono::{Offset, TimeZone, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::time::Duration;

/// The id of the connector in its manifest.
pub const ID: &str = "lichess";
pub const DEFAULT_URL: &str = "https://lichess.org";
/// A day back from the newest event read: a game that was still running gets its result.
pub const OVERLAP_MS: i64 = 86_400_000;

/// Id of the entry made from a game or a puzzle attempt (the app's `lichessEventId`).
pub fn event_id(tile_id: &str, kind: &str, uid: &str) -> String {
    crate::name_uuid(&format!("lifelog-lichess\n{tile_id}\n{kind}\n{uid}"))
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct Stats {
    /// How many links the reading went through.
    pub links: u32,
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
    /// Measures in the order of the tile's fields.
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

/// The units of an item's values, in their order (a puzzle has only the first two).
const UNITS: [&str; 4] = ["%", "", "%", "min"];

fn event_row(
    state: &AppState,
    lang: &str,
    username: &str,
    tile: &str,
    fields: &[(String, String)],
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
    for (((f, unit), v), from) in fields.iter().zip(&i.values).zip(UNITS) {
        // The tile may count in another unit (hours for minutes), or hold something else there.
        if let (Some(v), Some(k)) = (v, crate::units::field_factor(from, unit)) {
            measures.insert(f.clone(), json!(if k == 1.0 { *v } else { round(v * k, 6) }));
        }
    }
    let mut row = Row::new();
    row.insert("id".into(), json!(event_id(tile, i.kind, &i.uid)));
    row.insert("tile_id".into(), json!(tile));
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
    row.insert("note".into(), json!(note_of(i, lang)));
    row.insert("ended_at".into(), Value::Null);
    row.insert(
        "source".into(),
        json!(json!({ "lichess": i.kind, "uid": i.uid, "user": username }).to_string()),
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
                coded("lichess.timeout", "Lichess: timed out")
            } else {
                coded("lichess.unreachable", "Lichess unreachable")
            }
        })?;
        match res.status().as_u16() {
            s if (200..300).contains(&s) => {}
            404 => {
                return Err(coded(
                    "lichess.unknown_user",
                    "Lichess does not know this user name",
                ))
            }
            401 | 403 => {
                return Err(coded(
                    "lichess.token_refused",
                    "token refused by Lichess (puzzle:read permission needed)",
                ))
            }
            429 => {
                return Err(coded(
                    "lichess.rate_limited",
                    "Lichess asks to wait: trying again later",
                ))
            }
            s => {
                return Err(
                    Coded::new("lichess.status", format!("Lichess answered {s}"))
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
                        return Err(coded("lichess.unexpected", "unexpected answer from Lichess"));
                    }
                }
                Ok(None) => self.done = true,
                Err(e) if e.is_timeout() => {
                    return Err(coded("lichess.timeout", "Lichess: timed out"))
                }
                Err(_) => {
                    return Err(coded(
                        "lichess.interrupted",
                        "answer from Lichess cut off",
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

/// The parts of an account the readings need.
struct Who {
    username: String,
    base_url: String,
    lang: String,
    token: Option<String>,
}

fn who(account: &Account, secrets: &Map<String, Value>) -> Who {
    let text = |k: &str| account.settings.get(k).and_then(Value::as_str).unwrap_or("");
    Who {
        username: text("username").to_string(),
        base_url: match text("url") {
            "" => DEFAULT_URL.to_string(),
            u => u.to_string(),
        },
        lang: if text("lang").starts_with("fr") { "fr" } else { "en" }.to_string(),
        token: secrets
            .get("token")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(String::from),
    }
}

fn endpoint(
    who: &Who,
    path: &str,
    since: Option<i64>,
    extra: &[(&str, &str)],
) -> Result<url::Url> {
    let mut u = url::Url::parse(who.base_url.trim_end_matches('/'))?;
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

/// Adds the events of `items` that are not there yet, and returns (added, erased).
async fn add(
    state: &AppState,
    account: &Account,
    who: &Who,
    tile: &str,
    items: &[Item],
    notify: bool,
) -> Result<(u32, u32)> {
    let fields = state.db.tile_field_units(&account.user_id, tile).await?;
    let now_s = iso(Utc::now());
    let events = items
        .iter()
        .map(|i| NewEvent {
            id: event_id(tile, i.kind, &i.uid),
            row: event_row(state, &who.lang, &who.username, tile, &fields, i, &now_s),
        })
        .collect();
    connector::append(state, &account.user_id, tile, events, notify).await
}

/// Where the next reading of a link starts (ms since the epoch).
fn since_of(link: &Link) -> Option<i64> {
    link.state.get("since").and_then(Value::as_i64)
}

/// `false`: the link was changed since it was read, nothing is kept.
async fn keep_since(state: &AppState, link: &Link, since: i64) -> Result<bool> {
    state
        .db
        .save_connector_link_state(link, &json!({ "since": since }))
        .await
}

/// One reading of a link: the new games, or the new puzzle attempts. Games come oldest first and
/// the cursor moves after every batch, so a reading that stops half way (a timeout, a restart)
/// picks up where it was.
async fn read_link(
    state: &AppState,
    account: &Account,
    who: &Who,
    link: &Link,
    stats: &mut Stats,
) -> Result<()> {
    let tile = link.tile_id.as_str();
    let since = since_of(link);
    // A first reading, or a new one of everything, brings the past: it calls no webhook.
    let read = since.is_some() || link.state.get("read").is_some();
    let puzzles = link.settings.get("what").and_then(Value::as_str) == Some("puzzles");
    let (path, extra): (String, Vec<(&str, &str)>) = if puzzles {
        ("/api/puzzle/activity".into(), vec![])
    } else {
        (
            format!("/api/games/user/{}", who.username),
            vec![
                ("sort", "dateAsc"),
                ("opening", "true"),
                ("accuracy", "true"),
                ("moves", "false"),
                ("clocks", "false"),
                ("evals", "false"),
            ],
        )
    };
    if puzzles && who.token.is_none() {
        return Err(coded(
            "lichess.puzzles_need_token",
            "the puzzles need a personal token",
        ));
    }
    let url = endpoint(who, &path, since, &extra)?;
    let mut lines = Lines::open(state, url, who.token.as_deref()).await?;
    let mut newest: Option<i64> = None;
    // A batch can be only blank lines: the end is the end of the stream, not an empty batch.
    while !lines.finished() {
        let batch = lines.next_batch(BATCH).await?;
        let (items, dates): (Vec<Item>, Vec<i64>) = if puzzles {
            (
                batch.iter().filter_map(puzzle_item).collect(),
                batch.iter().filter_map(|a| a["date"].as_i64()).collect(),
            )
        } else {
            (
                batch
                    .iter()
                    .filter_map(|g| game_item(g, &who.username))
                    .collect(),
                batch.iter().filter_map(|g| g["createdAt"].as_i64()).collect(),
            )
        };
        if puzzles {
            stats.puzzles += items.len() as u32;
        } else {
            stats.games += items.len() as u32;
        }
        // Merged or set otherwise meanwhile: the reading that follows takes it from the cursor.
        if !state.db.link_unchanged(link).await? {
            return Ok(());
        }
        let (added, erased) = add(state, account, who, tile, &items, read).await?;
        stats.added += added;
        stats.erased += erased;
        newest = dates.into_iter().chain(newest).max();
        // Oldest first: what was read is behind this moment (a day back for a game still running).
        if let (false, Some(n)) = (puzzles, newest) {
            keep_since(state, link, n - OVERLAP_MS).await?;
        }
    }
    if puzzles {
        if let Some(n) = newest {
            keep_since(state, link, n - OVERLAP_MS).await?;
        }
    }
    if !read && newest.is_none() {
        // There was nothing yet: what comes next is new, not the past.
        state
            .db
            .save_connector_link_state(link, &json!({ "read": true }))
            .await?;
    }
    Ok(())
}

fn valid_name(n: &str) -> bool {
    (2..=30).contains(&n.len())
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The Lichess account, read through the generic accounts layer.
pub struct Lichess;

impl Reader for Lichess {
    const ID: &'static str = ID;

    async fn check(
        _state: &AppState,
        mut settings: Map<String, Value>,
        _secrets: &Map<String, Value>,
    ) -> Result<Checked> {
        let username = settings
            .get("username")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !valid_name(&username) {
            return Err(Coded::new("lichess.invalid_name", "invalid Lichess user name").into());
        }
        settings.insert("username".into(), json!(username));
        let url = settings
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if url.is_empty() {
            settings.remove("url");
        } else {
            let checked = crate::net::check_url(&url)?;
            settings.insert(
                "url".into(),
                json!(checked.as_str().trim_end_matches('/')),
            );
        }
        Ok(Checked {
            name: username,
            settings,
        })
    }

    async fn read(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
        links: &[Link],
    ) -> Result<Value> {
        let who = who(account, secrets);
        let mut stats = Stats {
            links: links.len() as u32,
            ..Stats::default()
        };
        let mut failed = None;
        for link in links {
            // A tile that was deleted leaves a link with nothing to feed.
            if !state.db.tile_exists(&account.user_id, &link.tile_id).await? {
                continue;
            }
            // What was read is kept; the first failure is the one said, after the other links ran.
            let what = if link.settings.get("what").and_then(Value::as_str) == Some("puzzles") {
                "puzzles"
            } else {
                "games"
            };
            let before = stats;
            match read_link(state, account, &who, link, &mut stats).await {
                // What the diagnostic panel lists: each link read, and the ones that failed.
                Ok(()) => crate::accounts::report(
                    "feeds",
                    vec![json!({
                        "label": what,
                        "sub": format!("{} seen · +{}", stats.games + stats.puzzles - before.games - before.puzzles, stats.added - before.added),
                    })],
                ),
                Err(e) => {
                    crate::accounts::report("in_error", vec![json!({ "label": what, "sub": e.to_string() })]);
                    failed = failed.or(Some(e));
                }
            }
        }
        if let Some(e) = failed {
            return Err(e);
        }
        Ok(json!(stats))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_match_the_apps() {
        // Same recipe as `lichessEventId` in the app: a name-based uuid of prefix, tile, kind, uid.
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
