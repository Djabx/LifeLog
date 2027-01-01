//! Steam, read with the official Web API (`api.steampowered.com`): the account is a key and a
//! SteamID (everything else comes from `connectors/steam/manifest.json`, see `accounts.rs`).
//!
//! Each link of the account to a tile brings one thing, chosen in its settings:
//! - `achievements`: one entry per unlocked achievement, at the moment it was unlocked, noted
//!   "Game — Achievement";
//! - `playtime`: Steam only says the total minutes played per game, so each reading adds an entry
//!   per game played since the previous one, dated at the reading (readings are hourly, so the
//!   minutes land on the right day; after a long pause, at the game's last launch), with the
//!   difference in the first measure of the tile that can hold a duration. The first reading only records the
//!   totals as a starting point: Steam has no per-day history, so nothing is invented.
//!
//! The profile's "game details" must be public, or Steam says nothing. A title filter keeps only
//! the games whose name contains it. Reading again never makes duplicates (ids come from the
//! game and the achievement or the moment), and entries in the trash or erased for good stay out.

use crate::accounts::{Account, Checked, Link, Reader};
use crate::connector::{self, event_row, EventInput, NewEvent};
use crate::error::{coded, Coded};
use crate::units;
use crate::AppState;
use anyhow::Result;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::Duration;

pub const ID: &str = "steam";
/// How many games' achievements one reading looks at: a big library is read over several rounds.
const MAX_GAMES_PER_READING: usize = 150;
/// A gap between two readings longer than this (3 h, the default interval being 1 h) is a catch-up.
const CATCH_UP_MS: i64 = 3 * 3_600_000;

/// Id of the entry made from an achievement (`uid` = `<appid>:<apiname>`) or a stretch of play
/// (`<appid>:<last played>`), same recipe as in the manifest.
pub fn event_id(tile_id: &str, kind: &str, uid: &str) -> String {
    crate::name_uuid(&format!("lifelog-steam\n{tile_id}\n{kind}\n{uid}"))
}

pub struct Steam;

#[derive(Debug, Clone)]
struct Game {
    appid: u64,
    name: String,
    /// Total minutes played.
    minutes: u64,
    /// Unix seconds (0: never).
    last_played: i64,
}

/// Fewer games than this answering 5xx in a pass are broken games, not a Steam outage.
const MIN_GAMES_FOR_OUTAGE: usize = 3;

/// A pause before the second try of a refused or failed call (Steam answers 403 and 5xx under load).
const RETRY_AFTER: Duration = Duration::from_secs(2);

/// Whether the text of a 401/403 answer is Steam's own verdict on the key ("Access is denied.
/// Retrying will not help. Please verify your key= parameter."). Any other refusal (an empty
/// answer, a throttling page, a private profile) says nothing about the key.
fn says_bad_key(body: &str) -> bool {
    let b = body.to_lowercase();
    b.contains("access is denied") || b.contains("verify your")
}

/// What Steam said, short and as plain text, to tell the person why a request was denied (an HTML
/// tag or a very long page is of no use to them). The address of a request, which carries the key,
/// is never part of an answer, but any `key=` value is cut anyway.
fn snippet(body: &str) -> String {
    let mut plain = String::new();
    let mut in_tag = false;
    for c in body.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => plain.push(if c.is_whitespace() { ' ' } else { c }),
            _ => {}
        }
    }
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    let plain = match plain.find("key=") {
        Some(i) => plain[..i].trim_end().to_string(),
        None => plain,
    };
    plain.chars().take(120).collect()
}

/// Whether the text of a 403 answer says that what was asked is not public (`{"playerstats":
/// {"error":"Profile is not public"}}`). Steam also gives it for the stats of one game whose
/// details stay private although the profile and its game details are public.
fn says_not_public(body: &str) -> bool {
    body.to_lowercase().contains("not public")
}

fn has_code(e: &anyhow::Error, code: &str) -> bool {
    e.chain()
        .find_map(|c| c.downcast_ref::<Coded>())
        .is_some_and(|c| c.code == code)
}

/// One try of a call: the status and the text of the answer.
async fn attempt(
    state: &AppState,
    path: &str,
    query: &[(&str, &str)],
) -> Result<(reqwest::StatusCode, String)> {
    let res = state
        .http
        .get(format!(
            "{}/{path}",
            state
                .config
                .connector_setting("steam", "api")
                .unwrap_or("https://api.steampowered.com")
                .trim_end_matches('/')
        ))
        .query(query)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        // The address carries the key: it must not reach an error message, a log or the app.
        .map_err(|e| {
            coded(
                "steam.unreachable",
                format!("Steam is unreachable: {}", e.without_url()),
            )
        })?;
    let status = res.status();
    Ok((status, res.text().await.unwrap_or_default()))
}

/// One call of the Web API: the status and the JSON (empty for an answer without any). A refusal
/// (401/403) or a server error is tried once more after a pause, since Steam answers them
/// under load too; only a refusal that blames the key says the key is bad (`steam.bad_key`), any
/// other one is a passing `steam.denied` that never stops the account.
async fn call(
    state: &AppState,
    path: &str,
    query: &[(&str, &str)],
) -> Result<(reqwest::StatusCode, Value)> {
    let (mut status, mut body) = attempt(state, path, query).await?;
    // "Profile is not public" is Steam's verdict on what was asked (the profile, or the stats of
    // one game), not a passing failure: asking again changes nothing.
    if status == reqwest::StatusCode::FORBIDDEN && says_not_public(&body) {
        return Err(coded("steam.not_public", "Steam says the profile is not public"));
    }
    if status.is_server_error()
        || status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
    {
        tokio::time::sleep(RETRY_AFTER).await;
        (status, body) = attempt(state, path, query).await?;
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(coded("steam.rate_limited", "Steam asks to slow down"));
    }
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(if says_bad_key(&body) {
            coded("steam.bad_key", "Steam refused the API key")
        } else {
            let detail = snippet(&body);
            Coded::new(
                "steam.denied",
                format!("Steam denied the request ({status}) {detail}: it will be read again later"),
            )
            .with("status", status.as_u16())
            .with("detail", detail)
            .into()
        });
    }
    Ok((status, serde_json::from_str(&body).unwrap_or(Value::Null)))
}

fn is_denied(e: &anyhow::Error) -> bool {
    e.chain()
        .find_map(|c| c.downcast_ref::<crate::error::Coded>())
        .is_some_and(|c| c.code == "steam.denied")
}

async fn get(state: &AppState, path: &str, query: &[(&str, &str)]) -> Result<Value> {
    let (status, body) = call(state, path, query).await?;
    if !status.is_success() {
        return Err(Coded::new("steam.http", format!("Steam answered {status}"))
            .with("status", status.as_u16())
            .into());
    }
    Ok(body)
}

fn text<'a>(m: &'a Map<String, Value>, k: &str) -> &'a str {
    m.get(k).and_then(Value::as_str).unwrap_or("")
}

/// The 17-digit SteamID64 of an id as typed: a number is kept, a profile name (`vanity`) or the
/// address of a profile is looked up.
async fn steam_id(state: &AppState, key: &str, typed: &str) -> Result<String> {
    let typed = typed.trim().trim_end_matches('/');
    let last = typed.rsplit('/').next().unwrap_or(typed);
    if last.len() == 17 && last.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(last.to_string());
    }
    let v = get(
        state,
        "ISteamUser/ResolveVanityURL/v1/",
        &[("key", key), ("vanityurl", last)],
    )
    .await?;
    match v["response"]["steamid"].as_str() {
        Some(id) if v["response"]["success"] == 1 => Ok(id.to_string()),
        _ => Err(coded("steam.unknown_id", "SteamID not found")),
    }
}

async fn owned_games(state: &AppState, key: &str, steamid: &str) -> Result<Vec<Game>> {
    let private = || {
        coded(
            "steam.private",
            "profile or game details are private: make them public in Steam",
        )
    };
    let v = get(
        state,
        "IPlayerService/GetOwnedGames/v1/",
        &[
            ("key", key),
            ("steamid", steamid),
            ("include_appinfo", "1"),
            ("include_played_free_games", "1"),
        ],
    )
    .await
    .map_err(|e| if has_code(&e, "steam.not_public") { private() } else { e })?;
    let r = &v["response"];
    // A private profile (or private game details) answers with no list at all, sometimes with a
    // count of 0: either way it is said, not taken for an empty library.
    let Some(games) = r["games"].as_array() else {
        return Err(coded(
            "steam.private",
            "profile or game details are private: make them public in Steam",
        ));
    };
    Ok(games
        .iter()
        .filter_map(|g| {
            Some(Game {
                appid: g["appid"].as_u64()?,
                name: g["name"].as_str().unwrap_or("").to_string(),
                minutes: g["playtime_forever"].as_u64().unwrap_or(0),
                last_played: g["rtime_last_played"].as_i64().unwrap_or(0),
            })
        })
        .collect())
}

impl Reader for Steam {
    const ID: &'static str = ID;

    /// Steam only gives the total time played, not when.
    fn rereads(settings: &Map<String, Value>) -> bool {
        text(settings, "what") != "playtime"
    }

    async fn check(
        state: &AppState,
        mut settings: Map<String, Value>,
        secrets: &Map<String, Value>,
    ) -> Result<Checked> {
        let key = text(secrets, "key");
        let id = steam_id(state, key, text(&settings, "steamid")).await?;
        let v = get(
            state,
            "ISteamUser/GetPlayerSummaries/v2/",
            &[("key", key), ("steamids", &id)],
        )
        .await?;
        let name = v["response"]["players"][0]["personaname"]
            .as_str()
            .ok_or_else(|| coded("steam.unknown_id", "SteamID not found"))?
            .to_string();
        settings.insert("steamid".into(), json!(id));
        Ok(Checked { name, settings })
    }

    async fn read(
        state: &AppState,
        account: &Account,
        secrets: &Map<String, Value>,
        links: &[Link],
    ) -> Result<Value> {
        let key = text(secrets, "key");
        let steamid = text(&account.settings, "steamid");
        if links.is_empty() {
            return Ok(json!({ "games": 0, "links": 0, "added": 0, "erased": 0 }));
        }
        let games = owned_games(state, key, steamid).await?;
        let (mut added, mut erased) = (0, 0);
        let mut failed = None;
        for link in links {
            // A tile that was deleted leaves a link with nothing to feed.
            if !state
                .db
                .tile_exists(&account.user_id, &link.tile_id)
                .await?
            {
                continue;
            }
            let filter = text(&link.settings, "title_filter").to_lowercase();
            let wanted: Vec<&Game> = games
                .iter()
                .filter(|g| filter.is_empty() || g.name.to_lowercase().contains(&filter))
                .collect();
            let (a, e, err) = match text(&link.settings, "what") {
                "playtime" => read_playtime(state, account, link, &games, &wanted).await?,
                _ => read_achievements(state, account, link, key, steamid, &wanted).await?,
            };
            added += a;
            erased += e;
            // What was read is kept; the first failure is the one said, after the other links ran.
            failed = failed.or(err);
        }
        if let Some(e) = failed {
            return Err(e);
        }
        Ok(json!({ "games": games.len(), "links": links.len(), "added": added, "erased": erased }))
    }
}

/// The entries of a link are written to its tile.
async fn write(
    state: &AppState,
    account: &Account,
    link: &Link,
    entries: Vec<NewEvent>,
) -> Result<(u32, u32)> {
    // The first pass brings the past (a big library takes several rounds): only what comes after
    // it calls the tile's webhooks.
    let done = link.state.get("done") == Some(&json!(true));
    if !state.db.link_unchanged(link).await? {
        return Ok((0, 0));
    }
    connector::append(state, &account.user_id, &link.tile_id, entries, done).await
}

async fn read_playtime(
    state: &AppState,
    account: &Account,
    link: &Link,
    all: &[Game],
    wanted: &[&Game],
) -> Result<(u32, u32, Option<anyhow::Error>)> {
    // No "minutes" in the state: this is the first reading, which only takes the totals as the
    // starting point (Steam has no per-day history, so they cannot be told apart by day).
    let first = link.state.get("minutes").is_none();
    let before: HashMap<u64, u64> = link
        .state
        .get("minutes")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| Some((k.parse().ok()?, v.as_u64()?)))
                .collect()
        })
        .unwrap_or_default();
    let read_before = link.state.get("read_at").and_then(Value::as_i64).unwrap_or(0);
    let (fields, units): (Vec<String>, Vec<String>) = state
        .db
        .tile_field_units(&account.user_id, &link.tile_id)
        .await?
        .into_iter()
        .unzip();
    // The tile may count in hours, or hold something else first.
    let taker = units::place("min", &units);
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut entries = vec![];
    // After a long pause (server off), what was played is dated by its last launch when that falls
    // in the gap; otherwise it was played since the previous reading, hence today.
    let caught_up = read_before > 0 && now_ms - read_before > CATCH_UP_MS;
    for g in wanted.iter().filter(|_| !first) {
        let delta = g
            .minutes
            .saturating_sub(before.get(&g.appid).copied().unwrap_or(0));
        if delta == 0 {
            continue;
        }
        let launched = g.last_played * 1000;
        let at = if caught_up && launched > read_before && launched <= now_ms {
            launched
        } else {
            now_ms
        };
        // The total makes the id: minutes that came without a new "last played" are not lost.
        let uid = format!("{}:{}:{}", g.appid, g.last_played, g.minutes);
        let id = event_id(&link.tile_id, "playtime", &uid);
        let source = json!({ "steam": "playtime", "uid": uid, "game": g.name });
        let mut measures = vec![None; fields.len()];
        if let Some((i, k)) = taker {
            measures[i] = Some((delta as f64 * k * 100.0).round() / 100.0);
        }
        entries.push(NewEvent {
            row: event_row(
                state,
                &EventInput {
                    tile: &link.tile_id,
                    id: &id,
                    at_ms: at,
                    fields: &fields,
                    measures: &measures,
                    note: &g.name,
                    source: &source,
                },
            ),
            id,
        });
    }
    let (added, erased) = write(state, account, link, entries).await?;
    let minutes: Map<String, Value> = all
        .iter()
        .map(|g| (g.appid.to_string(), json!(g.minutes)))
        .collect();
    state
        .db
        .save_connector_link_state(link, &json!({ "minutes": minutes, "read_at": now_ms, "done": true }))
        .await?;
    Ok((added, erased, None))
}

async fn read_achievements(
    state: &AppState,
    account: &Account,
    link: &Link,
    key: &str,
    steamid: &str,
    wanted: &[&Game],
) -> Result<(u32, u32, Option<anyhow::Error>)> {
    // For each game, the "last played" it was read at: a game is read again only after it was played.
    let mut seen: Map<String, Value> = link
        .state
        .get("seen")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let fields = state
        .db
        .tile_field_ids(&account.user_id, &link.tile_id)
        .await?;
    let due: Vec<&&Game> = wanted
        .iter()
        .filter(|g| g.minutes > 0)
        .filter(|g| {
            seen.get(&g.appid.to_string())
                .and_then(Value::as_i64)
                .is_none_or(|at| g.last_played > at)
        })
        .collect();
    let batch: Vec<&&Game> = due.iter().copied().take(MAX_GAMES_PER_READING).collect();
    // The pass is complete when nothing is left for the next round.
    let all_done = batch.len() == due.len();
    let mut entries = vec![];
    let mut failed: Option<anyhow::Error> = None;
    let mut denied = 0;
    let mut skipped = 0;
    let mut private_games = 0;
    let mut last_5xx = 0;
    let tried = batch.len();
    // What the diagnostic panel lists: games that failed, and games whose stats are private.
    let (mut in_error, mut set_aside): (Vec<Value>, Vec<Value>) = (vec![], vec![]);
    let item = |g: &Game, status: String| json!({ "label": g.name, "sub": format!("appid {}", g.appid), "status": status });
    for g in batch {
        let appid = g.appid.to_string();
        // Steam is asked politely: a library has hundreds of games.
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (status, v) = match call(
            state,
            "ISteamUserStats/GetPlayerAchievements/v1/",
            &[
                ("key", key),
                ("steamid", steamid),
                ("appid", &appid),
                ("l", "english"),
            ],
        )
        .await
        {
            Ok(r) => r,
            // One game that Steam denies (its details are private, say) must not stop the others:
            // its turn comes again next round. Three denials in a row end the pass, as does
            // anything that is not about one game (the key, the network, the rate limit).
            // The stats of this game are private: nothing to read there. It is asked again only
            // after the game is played (the profile and the other games are fine).
            Err(e) if has_code(&e, "steam.not_public") => {
                tracing::info!("steam: stats of game {appid} are private, left aside");
                private_games += 1;
                set_aside.push(item(g, String::new()));
                seen.insert(appid, json!(g.last_played));
                continue;
            }
            Err(e) if is_denied(&e) => {
                in_error.push(item(g, format!("{e}")));
                denied += 1;
                failed.get_or_insert(e);
                if denied >= 3 {
                    break;
                }
                continue;
            }
            Err(e) => {
                failed = Some(e);
                break;
            }
        };
        // A game without achievements (or stats) answers 400: nothing to read there.
        match status {
            s if s.is_success() => {
                for a in v["playerstats"]["achievements"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    let (Some(api), Some(at)) = (a["apiname"].as_str(), a["unlocktime"].as_i64())
                    else {
                        continue;
                    };
                    if a["achieved"] != 1 || at <= 0 {
                        continue;
                    }
                    let uid = format!("{appid}:{api}");
                    let id = event_id(&link.tile_id, "achievement", &uid);
                    let title = a["name"].as_str().unwrap_or(api);
                    let source = json!({ "steam": "achievement", "uid": uid, "game": g.name });
                    entries.push(NewEvent {
                        row: event_row(
                            state,
                            &EventInput {
                                tile: &link.tile_id,
                                id: &id,
                                at_ms: at * 1000,
                                fields: &fields,
                                measures: &[],
                                note: &format!("{} — {title}", g.name),
                                source: &source,
                            },
                        ),
                        id,
                    });
                }
            }
            reqwest::StatusCode::BAD_REQUEST => {}
            // Steam keeps answering 5xx for some games (broken stats): that game is left for the
            // next round, quietly, so that it does not mark the whole account as failing.
            s if s.is_server_error() => {
                tracing::warn!("steam: {s} for game {appid}, left for the next round");
                skipped += 1;
                last_5xx = s.as_u16();
                in_error.push(item(g, s.as_u16().to_string()));
                continue;
            }
            s => {
                in_error.push(item(g, s.as_u16().to_string()));
                // One game that fails must not stop the others: its turn comes again next round.
                failed.get_or_insert(
                    crate::error::Coded::new(
                        "steam.http",
                        format!("Steam answered {s} for game {appid}"),
                    )
                    .with("status", s.as_u16())
                    .into(),
                );
                continue;
            }
        }
        denied = 0;
        seen.insert(appid, json!(g.last_played));
    }
    // Every game of a pass answering 5xx is Steam being down, not a few broken games. One or two
    // games left in a pass (the others being read or set aside) prove nothing: a game that always
    // answers 500 would flag the account for good.
    if tried >= MIN_GAMES_FOR_OUTAGE && skipped == tried {
        failed.get_or_insert(
            Coded::new("steam.http", format!("Steam answered {last_5xx}"))
                .with("status", last_5xx)
                .into(),
        );
    }
    // Every game of the pass being private is the profile (or its game details) being private.
    if tried > 0 && private_games == tried {
        failed.get_or_insert(coded(
            "steam.private",
            "profile or game details are private: make them public in Steam",
        ));
    }
    crate::accounts::report("in_error", in_error);
    crate::accounts::report("set_aside", set_aside);
    let (added, erased) = write(state, account, link, entries).await?;
    let done = all_done && failed.is_none() && skipped == 0 || link.state.get("done") == Some(&json!(true));
    state
        .db
        .save_connector_link_state(link, &json!({ "seen": seen, "done": done }))
        .await?;
    Ok((added, erased, failed))
}
