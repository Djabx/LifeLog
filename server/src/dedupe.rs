//! The same outing often arrives twice: from Apple Health and from Strava, or from Garmin.
//! Two entries of one tile that start a few minutes apart, end close together and come from
//! different importers are one entry: the richest source stays, takes what the other knows (its
//! note and files) and the other one stays, marked as the same fact (`event.same_as`): the app shows
//! one entry whose measures are both entries' measures, and the next import does not bring it back.

use crate::db::{decode, Row};
use crate::manifest::Deduped;
use crate::AppState;
use anyhow::Result;
use chrono::DateTime;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

/// How far apart two starts (and two ends) can be for one outing, in minutes.
pub const WINDOW_MIN: i64 = 10;

/// Which connector an entry comes from and how it is deduplicated (its manifest's `dedupe`):
/// hand-typed entries and other connectors are left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Kind {
    /// The connector's id, what `source.also` lists.
    pub name: &'static str,
    /// Entries of one group can be the same thing seen by two connectors.
    pub group: &'static str,
    /// Who keeps the entry: the higher rank (the one that carries the trace first).
    pub rank: u8,
}

pub fn kind_of(source: Option<&str>) -> Option<Kind> {
    let (name, d) = crate::manifest::dedupe_of(source)?;
    Some(Kind {
        name,
        group: d.group,
        rank: d.rank,
    })
}

#[derive(Debug, Clone)]
pub struct Candidate {
    pub id: String,
    pub occurred_at: String,
    pub ended_at: Option<String>,
    pub measures: Option<Map<String, Value>>,
    pub note: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, PartialEq)]
pub struct Merge {
    pub keep: String,
    pub drop: String,
    pub measures: Option<Map<String, Value>>,
    pub ended_at: Option<String>,
    pub note: Option<String>,
    pub source: String,
}

fn ms(t: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(t)
        .ok()
        .map(|d| d.timestamp_millis())
}

/// Two outings that start together but end far apart are two outings.
fn same_end(a: &Candidate, b: &Candidate) -> bool {
    match (
        a.ended_at.as_deref().and_then(ms),
        b.ended_at.as_deref().and_then(ms),
    ) {
        (Some(x), Some(y)) => (x - y).abs() <= WINDOW_MIN * 60_000,
        _ => true,
    }
}

/// The merges to make among the entries of one tile: the closest starts first, each entry in
/// one pair only.
pub fn plan(events: &[Candidate]) -> Vec<Merge> {
    let mut items: Vec<(&Candidate, Kind, i64)> = events
        .iter()
        .filter_map(|e| Some((e, kind_of(e.source.as_deref())?, ms(&e.occurred_at)?)))
        .collect();
    items.sort_by_key(|(_, _, t)| *t);
    let mut pairs: Vec<(i64, usize, usize)> = Vec::new();
    for i in 0..items.len() {
        for j in i + 1..items.len() {
            let d = items[j].2 - items[i].2;
            if d > WINDOW_MIN * 60_000 {
                break;
            }
            if items[j].1.group == items[i].1.group
                && items[j].1.name != items[i].1.name
                && same_end(items[i].0, items[j].0)
            {
                pairs.push((d, i, j));
            }
        }
    }
    pairs.sort();
    let mut used = BTreeSet::new();
    let mut out = Vec::new();
    for (_, i, j) in pairs {
        if used.contains(&i) || used.contains(&j) {
            continue;
        }
        used.insert(i);
        used.insert(j);
        let (keep, drop) = if items[i].1.rank > items[j].1.rank {
            (&items[i], &items[j])
        } else {
            (&items[j], &items[i])
        };
        let mut measures = drop.0.measures.clone().unwrap_or_default();
        measures.extend(keep.0.measures.clone().unwrap_or_default());
        let mut source: Map<String, Value> = keep
            .0
            .source
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        let mut also: Vec<Value> = source
            .get("also")
            .and_then(|a| a.as_array().cloned())
            .unwrap_or_default();
        if !also.iter().any(|a| a == drop.1.name) {
            also.push(json!(drop.1.name));
        }
        source.insert("also".into(), Value::Array(also));
        out.push(Merge {
            keep: keep.0.id.clone(),
            drop: drop.0.id.clone(),
            measures: (!measures.is_empty()).then_some(measures),
            ended_at: keep.0.ended_at.clone().or_else(|| drop.0.ended_at.clone()),
            note: keep.0.note.clone().or_else(|| drop.0.note.clone()),
            source: Value::Object(source).to_string(),
        });
    }
    out
}

fn candidate(r: &Row) -> Option<Candidate> {
    let text = |k: &str| r.get(k).and_then(|v| v.as_str()).map(String::from);
    Some(Candidate {
        id: text("id")?,
        occurred_at: text("occurred_at")?,
        ended_at: text("ended_at"),
        measures: text("measures").and_then(|m| serde_json::from_str(&m).ok()),
        note: text("note"),
        source: text("source"),
    })
}

impl crate::db::Db {
    /// The tiles that can hold a duplicate: entries from two connectors of one group. Each
    /// connector's entries are found by its manifest condition (see `manifest::deduped`).
    async fn dedupe_tiles(&self, user_id: &str, deduped: &[Deduped]) -> Result<Vec<String>> {
        use sqlx::Row as _;
        let mut found = Vec::new();
        for d in deduped {
            let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT DISTINCT tile_id FROM event WHERE user_id = $1 AND deleted_at IS NULL AND same_as IS NULL AND ({})",
                d.sql
            )))
            .bind(user_id)
            .fetch_all(&self.pool)
            .await?;
            let tiles = rows
                .iter()
                .map(|r| r.try_get::<String, _>("tile_id"))
                .collect::<Result<Vec<_>, _>>()?;
            found.push((d.clone(), tiles));
        }
        Ok(tiles_to_scan(&found))
    }

    async fn source_events(
        &self,
        user_id: &str,
        tile: &str,
        deduped: &[Deduped],
    ) -> Result<Vec<Row>> {
        let any = deduped
            .iter()
            .map(|d| format!("({})", d.sql))
            .collect::<Vec<_>>()
            .join(" OR ");
        if any.is_empty() {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT * FROM event WHERE user_id = $1 AND tile_id = $2 AND deleted_at IS NULL AND same_as IS NULL AND ({any})"
        )))
        .bind(user_id)
        .bind(tile)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(|r| decode("event", r)).collect()
    }

    /// The events linked to this one as the same fact.
    async fn same_events(&self, user_id: &str, event: &str) -> Result<Vec<Row>> {
        let rows = sqlx::query("SELECT * FROM event WHERE user_id = $1 AND same_as = $2")
            .bind(user_id)
            .bind(event)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(|r| decode("event", r)).collect()
    }

    async fn event_attachments(&self, user_id: &str, event: &str) -> Result<Vec<Row>> {
        let rows = sqlx::query("SELECT * FROM attachment WHERE user_id = $1 AND event_id = $2")
            .bind(user_id)
            .bind(event)
            .fetch_all(&self.pool)
            .await?;
        rows.iter().map(|r| decode("attachment", r)).collect()
    }
}

/// Merges the duplicates of one user (of these tiles, or of all those that can have some).
/// Returns how many entries were merged away.
pub async fn merge_duplicates(
    state: &AppState,
    user_id: &str,
    tiles: Option<&[String]>,
) -> Result<usize> {
    let deduped = crate::manifest::deduped();
    let tiles = match tiles {
        Some(t) => t.to_vec(),
        None => state.db.dedupe_tiles(user_id, &deduped).await?,
    };
    let mut n = 0;
    for tile in tiles {
        let rows = state.db.source_events(user_id, &tile, &deduped).await?;
        let cands: Vec<Candidate> = rows.iter().filter_map(candidate).collect();
        let merges = plan(&cands);
        if merges.is_empty() {
            continue;
        }
        let mut changes = crate::db::ChangeSet::default();
        for m in &merges {
            // A device's clock can be ahead of ours: its rows must not win over the merge.
            for r in &rows {
                if r["id"] == m.keep || r["id"] == m.drop {
                    if let Some(at) = r["updated_at"].as_str() {
                        state.hlc.receive(at);
                    }
                }
            }
            let by_id = |id: &str| rows.iter().find(|r| r["id"] == id).cloned();
            let (Some(mut keep), Some(mut drop)) = (by_id(&m.keep), by_id(&m.drop)) else {
                continue;
            };
            // The measures stay where they are: the app shows both entries' measures together.
            keep.insert("ended_at".into(), json!(m.ended_at));
            keep.insert("note".into(), json!(m.note));
            keep.insert("source".into(), json!(m.source));
            for r in [&mut keep, &mut drop] {
                r.insert("updated_at".into(), json!(state.hlc.now()));
                r.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
            }
            drop.insert("same_as".into(), json!(m.keep));
            // The files of the entry that goes stay on the one that remains.
            for mut a in state.db.event_attachments(user_id, &m.drop).await? {
                if let Some(at) = a["updated_at"].as_str() {
                    state.hlc.receive(at);
                }
                a.insert("event_id".into(), json!(m.keep));
                a.insert("updated_at".into(), json!(state.hlc.now()));
                a.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                changes.attachment.push(a);
            }
            // What was already the same fact as the one that goes follows it: links stay flat.
            for mut e in state.db.same_events(user_id, &m.drop).await? {
                if let Some(at) = e["updated_at"].as_str() {
                    state.hlc.receive(at);
                }
                e.insert("same_as".into(), json!(m.keep));
                e.insert("updated_at".into(), json!(state.hlc.now()));
                e.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
                changes.event.push(e);
            }
            changes.event.push(keep);
            changes.event.push(drop);
            n += 1;
        }
        if !changes.is_empty() {
            let sum = state.db.apply_with(user_id, &changes, false).await?;
            if sum.ignored > 0 {
                tracing::warn!("duplicate merge: {} rows ignored", sum.ignored);
            }
        }
    }
    Ok(n)
}

/// The tiles where two connectors of one group have entries (`found`: each connector's tiles).
pub fn tiles_to_scan(found: &[(Deduped, Vec<String>)]) -> Vec<String> {
    use std::collections::BTreeMap;
    let mut seen: BTreeMap<(&str, &str), BTreeSet<&str>> = BTreeMap::new();
    for (d, tiles) in found {
        for t in tiles {
            seen.entry((t.as_str(), d.dedupe.group))
                .or_default()
                .insert(d.id);
        }
    }
    let out: BTreeSet<String> = seen
        .into_iter()
        .filter(|(_, ids)| ids.len() > 1)
        .map(|((t, _), _)| t.to_string())
        .collect();
    out.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn any_group_of_the_manifests_is_scanned_a_new_connector_too() {
        let d = |id: &'static str, group: &'static str| Deduped {
            id,
            dedupe: crate::manifest::Dedupe { group, rank: 0 },
            sql: String::new(),
        };
        let tiles = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let found = vec![
            (d("health", "outing"), tiles(&["a", "b", "c"])),
            (d("garmin", "outing"), tiles(&["b"])),
            (d("strava", "outing"), tiles(&["c", "d"])),
            (d("scale", "weight"), tiles(&["a", "e"])),
        ];
        assert_eq!(tiles_to_scan(&found), ["b", "c"]);
        assert!(tiles_to_scan(&[]).is_empty());
    }

    fn c(id: &str, at: &str, source: Value) -> Candidate {
        Candidate {
            id: id.into(),
            occurred_at: at.into(),
            ended_at: None,
            measures: None,
            note: None,
            source: Some(source.to_string()),
        }
    }
    fn strava() -> Value {
        json!({"trace": "gpx", "uid": "strava:1", "from": "strava", "h": ""})
    }
    fn health() -> Value {
        json!({"health": "w1", "h": ""})
    }

    #[test]
    fn tells_the_importers_apart() {
        let name = |s: Option<&str>| kind_of(s).map(|k| k.name);
        assert_eq!(name(Some(&strava().to_string())), Some("strava"));
        assert_eq!(name(Some(r#"{"trace":"fit","uid":"x"}"#)), Some("trace"));
        assert_eq!(name(Some(&health().to_string())), Some("health"));
        assert_eq!(name(Some(r#"{"sha":"x","forge":"f"}"#)), None);
        assert_eq!(name(Some(r#"{"lichess":"game","uid":"x"}"#)), None);
        assert_eq!(name(Some("nope")), None);
        assert_eq!(name(None), None);
    }

    #[test]
    fn keeps_strava_and_takes_what_apple_health_knows() {
        let mut h = c("h", "2026-08-07T16:06:00Z", health());
        h.measures = json!({"dist": 6.01, "kcal": 500}).as_object().cloned();
        h.ended_at = Some("2026-08-07T17:03:00Z".into());
        h.note = Some("Lunch".into());
        let mut s = c("s", "2026-08-07T16:06:30Z", strava());
        s.measures = json!({"dist": 5.95}).as_object().cloned();
        let m = plan(&[h, s]);
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].keep.as_str(), m[0].drop.as_str()), ("s", "h"));
        assert_eq!(
            m[0].measures,
            json!({"dist": 5.95, "kcal": 500}).as_object().cloned()
        );
        assert_eq!(m[0].ended_at.as_deref(), Some("2026-08-07T17:03:00Z"));
        assert_eq!(m[0].note.as_deref(), Some("Lunch"));
        let src: Value = serde_json::from_str(&m[0].source).unwrap();
        assert_eq!(src["also"], json!(["health"]));
    }

    #[test]
    fn leaves_far_apart_one_source_hand_typed_or_different_ends() {
        assert!(plan(&[
            c("h", "2026-08-07T16:00:00Z", health()),
            c("s", "2026-08-07T17:00:00Z", strava())
        ])
        .is_empty());
        let mut other = strava();
        other["uid"] = json!("strava:2");
        assert!(plan(&[
            c("a", "2026-08-07T16:00:00Z", strava()),
            c("b", "2026-08-07T16:02:00Z", other)
        ])
        .is_empty());
        let mut hand = c("a", "2026-08-07T16:00:00Z", strava());
        hand.source = None;
        assert!(plan(&[hand, c("b", "2026-08-07T16:02:00Z", strava())]).is_empty());
        let mut h = c("h", "2026-08-07T16:00:00Z", health());
        h.ended_at = Some("2026-08-07T16:20:00Z".into());
        let mut s = c("s", "2026-08-07T16:01:00Z", strava());
        s.ended_at = Some("2026-08-07T17:30:00Z".into());
        assert!(plan(&[h, s]).is_empty());
    }

    #[test]
    fn pairs_each_entry_once_with_the_nearest_start() {
        let m = plan(&[
            c("h1", "2026-08-07T16:00:00Z", health()),
            c("s1", "2026-08-07T16:03:00Z", strava()),
            c("h2", "2026-08-07T16:04:00Z", health()),
        ]);
        assert_eq!(m.len(), 1);
        assert_eq!((m[0].keep.as_str(), m[0].drop.as_str()), ("s1", "h2"));
    }

    #[test]
    fn a_trace_file_wins_over_apple_health() {
        let t = c(
            "g",
            "2026-08-07T16:01:00Z",
            json!({"trace": "gpx", "uid": "u", "h": ""}),
        );
        let m = plan(&[c("h", "2026-08-07T16:00:00Z", health()), t]);
        assert_eq!(m[0].keep, "g");
    }
}
