//! The same outing often arrives twice: from Apple Health and from Strava (and later from Garmin…).
//! Two entries of one tracker that start a few minutes apart, end close together and come from
//! different importers are one entry: the richest source stays, takes what the other knows (its
//! measures, its note, its files) and the other goes to the trash, so the next import does not bring
//! it back.

use crate::db::{decode, Row};
use crate::AppState;
use anyhow::Result;
use chrono::DateTime;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

/// How far apart two starts (and two ends) can be for one outing, in minutes.
pub const WINDOW_MIN: i64 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Strava,
    Trace,
    Health,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Strava => "strava",
            Kind::Trace => "trace",
            Kind::Health => "health",
        }
    }
    /// Who keeps the entry: the one that carries the trace first.
    pub fn rank(self) -> u8 {
        match self {
            Kind::Strava => 2,
            Kind::Trace => 1,
            Kind::Health => 0,
        }
    }
}

/// Which importer an entry comes from; hand-typed and other sources are left alone.
pub fn kind_of(source: Option<&str>) -> Option<Kind> {
    let v: Value = serde_json::from_str(source?).ok()?;
    if v["health"].is_string() {
        Some(Kind::Health)
    } else if v["trace"].is_string() {
        Some(if v["from"] == "strava" {
            Kind::Strava
        } else {
            Kind::Trace
        })
    } else {
        None
    }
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

/// The merges to make among the entries of one tracker: the closest starts first, each entry in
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
            if items[j].1 != items[i].1 && same_end(items[i].0, items[j].0) {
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
        let (keep, drop) = if items[i].1.rank() > items[j].1.rank() {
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
        if !also.iter().any(|a| a == drop.1.name()) {
            also.push(json!(drop.1.name()));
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
    /// The trackers that hold a trace entry: only they can have a duplicate.
    async fn trace_trackers(&self, user_id: &str) -> Result<Vec<String>> {
        use sqlx::Row as _;
        let rows = sqlx::query(
            "SELECT DISTINCT tracker_id FROM event WHERE user_id = $1 AND deleted_at IS NULL AND source LIKE '%\"trace\":%'",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| Ok(r.try_get::<String, _>("tracker_id")?))
            .collect()
    }

    async fn source_events(&self, user_id: &str, tracker: &str) -> Result<Vec<Row>> {
        let rows = sqlx::query(
            "SELECT * FROM event WHERE user_id = $1 AND tracker_id = $2 AND deleted_at IS NULL AND (source LIKE '%\"health\":%' OR source LIKE '%\"trace\":%')",
        )
        .bind(user_id)
        .bind(tracker)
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

/// Merges the duplicates of one user (of these trackers, or of all those that can have some).
/// Returns how many entries were merged away.
pub async fn merge_duplicates(
    state: &AppState,
    user_id: &str,
    trackers: Option<&[String]>,
) -> Result<usize> {
    let trackers = match trackers {
        Some(t) => t.to_vec(),
        None => state.db.trace_trackers(user_id).await?,
    };
    let mut n = 0;
    for tracker in trackers {
        let rows = state.db.source_events(user_id, &tracker).await?;
        let cands: Vec<Candidate> = rows.iter().filter_map(candidate).collect();
        let merges = plan(&cands);
        if merges.is_empty() {
            continue;
        }
        let mut changes = crate::db::ChangeSet::default();
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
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
            keep.insert(
                "measures".into(),
                m.measures
                    .as_ref()
                    .map_or(Value::Null, |x| json!(Value::Object(x.clone()).to_string())),
            );
            keep.insert("ended_at".into(), json!(m.ended_at));
            keep.insert("note".into(), json!(m.note));
            keep.insert("source".into(), json!(m.source));
            for r in [&mut keep, &mut drop] {
                r.insert("updated_at".into(), json!(state.hlc.now()));
                r.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
            }
            drop.insert("deleted_at".into(), json!(now));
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(kind_of(Some(&strava().to_string())), Some(Kind::Strava));
        assert_eq!(
            kind_of(Some(r#"{"trace":"fit","uid":"x"}"#)),
            Some(Kind::Trace)
        );
        assert_eq!(kind_of(Some(&health().to_string())), Some(Kind::Health));
        assert_eq!(kind_of(Some(r#"{"sha":"x","forge":"f"}"#)), None);
        assert_eq!(kind_of(Some("nope")), None);
        assert_eq!(kind_of(None), None);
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
