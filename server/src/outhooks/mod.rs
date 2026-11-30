//! Outgoing webhooks: when an entry of a tracker changes, the server calls the addresses
//! set on that tracker.
//!
//! Every write of an event goes through [`crate::db::Db::apply`], which hands the changed
//! rows to [`enqueue`] inside the same transaction: one pending row per webhook in
//! `out_delivery`, so nothing is lost if the server stops before sending. [`send::run`]
//! then sends what is due, signs the JSON format (Standard Webhooks) and retries a failed
//! call for about a day, then turns the webhook off.
//!
//! An event reaches the server once, whichever device sent it first: the same row pushed
//! again by another device is ignored by the merge, so it never goes out twice.

pub mod routes;
pub mod send;
pub mod text;

use crate::db::Row;
use anyhow::Result;
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::Row as _;
use std::collections::HashMap;

/// What happened to an entry.
pub const EVENTS: [&str; 5] = [
    "entry.created",
    "entry.updated",
    "entry.deleted",
    "span.started",
    "span.stopped",
];

/// How the body is shaped.
pub const FORMATS: [&str; 4] = ["json", "discord", "slack", "ntfy"];

/// Older changes are not sent: they come from a device that syncs for the first time, or
/// from an import, not from something that just happened.
pub const STALE_DAYS: i64 = 7;

/// An event row written by a merge, with what it was before.
#[derive(Debug, Clone)]
pub struct Change {
    pub row: Row,
    pub prev: Option<Prev>,
}

/// The state of an event before a merge.
#[derive(Debug, Clone, Copy)]
pub struct Prev {
    pub deleted: bool,
    pub ended: bool,
}

/// What a change means for the webhooks, if anything.
///
/// On a span tracker, a period that starts is `span.started` and one that gets its end is
/// `span.stopped`. A whole period added at once (with its end) is an `entry.created`.
pub fn classify(
    prev: Option<Prev>,
    deleted: bool,
    ended: bool,
    span: bool,
) -> Option<&'static str> {
    let live_before = prev.is_some_and(|p| !p.deleted);
    if deleted {
        return live_before.then_some("entry.deleted");
    }
    if !live_before {
        // New, or back from the trash.
        return Some(if span && !ended {
            "span.started"
        } else {
            "entry.created"
        });
    }
    let was_running = prev.is_some_and(|p| !p.ended);
    Some(if span && was_running && ended {
        "span.stopped"
    } else {
        "entry.updated"
    })
}

pub(crate) fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn parse(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

/// When a row was changed: its `updated_at` is a hybrid clock (`<ms>-<counter>-<device>`).
pub(crate) fn changed_at(updated_at: &str) -> Option<DateTime<Utc>> {
    let ms = updated_at.split('-').next()?;
    match ms.parse::<i64>() {
        Ok(ms) if ms.to_string().len() >= 12 => DateTime::from_timestamp_millis(ms),
        _ => parse(updated_at),
    }
}

/// A tracker as the webhooks describe it.
#[derive(Debug, Clone, Serialize)]
pub struct TrackerInfo {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    #[serde(skip)]
    pub span: bool,
    /// Field id → (name, unit).
    #[serde(skip)]
    pub fields: Vec<(String, String, Option<String>)>,
}

/// The JSON body of a call: `{ type, timestamp, data: { tracker, entry } }`.
pub fn body(
    kind: &str,
    tracker: &TrackerInfo,
    row: &Row,
    include_note: bool,
    now: DateTime<Utc>,
) -> Value {
    let s = |c: &str| row.get(c).and_then(Value::as_str).map(str::to_string);
    let mut entry = Map::new();
    entry.insert("id".into(), json!(s("id")));
    entry.insert("occurred_at".into(), json!(s("occurred_at")));
    entry.insert("ended_at".into(), json!(s("ended_at")));
    entry.insert(
        "tz_offset".into(),
        json!(row.get("tz_offset").and_then(Value::as_i64).unwrap_or(0)),
    );
    if let (Some(a), Some(b)) = (
        s("occurred_at").and_then(|x| parse(&x)),
        s("ended_at").and_then(|x| parse(&x)),
    ) {
        entry.insert(
            "duration_minutes".into(),
            json!((b - a).num_minutes().max(0)),
        );
    }
    if kind != "entry.deleted" {
        let given: Map<String, Value> = s("measures")
            .and_then(|m| serde_json::from_str(&m).ok())
            .unwrap_or_default();
        let measures: Vec<Value> = tracker
            .fields
            .iter()
            .filter_map(|(id, name, unit)| {
                given
                    .get(id)
                    .and_then(Value::as_f64)
                    .map(|v| json!({ "name": name, "unit": unit, "value": v }))
            })
            .collect();
        entry.insert("measures".into(), json!(measures));
        if include_note {
            if let Some(note) = s("note").filter(|n| !n.trim().is_empty()) {
                entry.insert("note".into(), json!(note));
            }
        }
    }
    json!({
        "type": kind,
        "timestamp": iso(now),
        "data": { "tracker": tracker, "entry": entry },
    })
}

/// An outgoing webhook as the app sees it (never its secret).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hook {
    pub id: String,
    pub tracker_id: String,
    pub name: String,
    pub url: String,
    pub format: String,
    pub events: Vec<String>,
    pub include_note: bool,
    pub lang: String,
    pub enabled: bool,
    pub created_at: String,
    pub last_attempt_at: Option<String>,
    pub last_status: Option<i64>,
    pub failing_since: Option<String>,
    pub next_retry_at: Option<String>,
}

pub(crate) const HOOK_COLUMNS: &str = "h.id, h.tracker_id, h.name, h.url, h.format, h.events, CAST(h.include_note AS BIGINT) AS include_note, h.lang, CAST(h.enabled AS BIGINT) AS enabled, h.created_at, h.last_attempt_at, CAST(h.last_status AS BIGINT) AS last_status, h.failing_since, (SELECT MIN(d.next_at) FROM out_delivery d WHERE d.hook_id = h.id AND d.at IS NULL AND d.attempt > 1) AS next_retry_at";

pub(crate) fn hook_of(r: &sqlx::any::AnyRow) -> Hook {
    Hook {
        id: r.get("id"),
        tracker_id: r.get("tracker_id"),
        name: r.get("name"),
        url: r.get("url"),
        format: r.get("format"),
        events: serde_json::from_str(&r.get::<String, _>("events")).unwrap_or_default(),
        include_note: r.get::<i64, _>("include_note") != 0,
        lang: r.get("lang"),
        enabled: r.get::<i64, _>("enabled") != 0,
        created_at: r.get("created_at"),
        last_attempt_at: r.get("last_attempt_at"),
        last_status: r.get("last_status"),
        failing_since: r.get("failing_since"),
        next_retry_at: r.get("next_retry_at"),
    }
}

/// The tracker, its span flag and its measures, as seen inside a transaction.
pub(crate) async fn tracker_info(
    conn: &mut sqlx::AnyConnection,
    user_id: &str,
    tracker_id: &str,
) -> Result<Option<TrackerInfo>> {
    let Some(t) = sqlx::query(
        "SELECT name, icon, CAST(COALESCE(span, 0) AS BIGINT) AS span FROM tracker WHERE user_id = $1 AND id = $2",
    )
    .bind(user_id)
    .bind(tracker_id)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let fields = sqlx::query(
        "SELECT id, name, unit FROM tracker_field WHERE user_id = $1 AND tracker_id = $2 AND deleted_at IS NULL ORDER BY sort_order",
    )
    .bind(user_id)
    .bind(tracker_id)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|r| (r.get("id"), r.get("name"), r.get("unit")))
    .collect();
    Ok(Some(TrackerInfo {
        id: tracker_id.to_string(),
        name: t.get("name"),
        icon: t.get("icon"),
        span: t.get::<i64, _>("span") != 0,
        fields,
    }))
}

/// Queues one call per matching webhook for the changed events (inside the merge's transaction).
pub async fn enqueue(
    tx: &mut sqlx::Transaction<'_, sqlx::Any>,
    user_id: &str,
    changes: &[Change],
) -> Result<()> {
    let now = Utc::now();
    let stale = now - Duration::days(STALE_DAYS);
    let mut by_tracker: HashMap<&str, Vec<&Change>> = HashMap::new();
    for c in changes {
        if let Some(t) = c.row.get("tracker_id").and_then(Value::as_str) {
            by_tracker.entry(t).or_default().push(c);
        }
    }
    for (tracker_id, list) in by_tracker {
        let hooks: Vec<(String, Vec<String>, bool)> = sqlx::query(
            "SELECT id, events, CAST(include_note AS BIGINT) AS include_note FROM out_hook WHERE user_id = $1 AND tracker_id = $2 AND enabled = 1",
        )
        .bind(user_id)
        .bind(tracker_id)
        .fetch_all(&mut **tx)
        .await?
        .iter()
        .map(|r| {
            (
                r.get::<String, _>("id"),
                serde_json::from_str(&r.get::<String, _>("events")).unwrap_or_default(),
                r.get::<i64, _>("include_note") != 0,
            )
        })
        .collect();
        if hooks.is_empty() {
            continue;
        }
        let Some(tracker) = tracker_info(tx, user_id, tracker_id).await? else {
            continue;
        };
        for c in list {
            let updated = c
                .row
                .get("updated_at")
                .and_then(Value::as_str)
                .and_then(changed_at);
            if updated.is_none_or(|u| u < stale) {
                continue;
            }
            let has = |col: &str| c.row.get(col).is_some_and(|v| !v.is_null());
            let Some(kind) = classify(c.prev, has("deleted_at"), has("ended_at"), tracker.span)
            else {
                continue;
            };
            for (hook_id, events, include_note) in &hooks {
                if !events.iter().any(|e| e == kind) {
                    continue;
                }
                let payload = body(kind, &tracker, &c.row, *include_note, now);
                sqlx::query(
                    "INSERT INTO out_delivery (id, hook_id, msg_id, event_id, event_type, payload, attempt, next_at) VALUES ($1, $2, $3, $4, $5, $6, 1, $7)",
                )
                .bind(uuid::Uuid::now_v7().to_string())
                .bind(hook_id)
                .bind(format!("msg_{}", uuid::Uuid::now_v7().simple()))
                .bind(c.row.get("id").and_then(Value::as_str))
                .bind(kind)
                .bind(payload.to_string())
                .bind(iso(now))
                .execute(&mut **tx)
                .await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEW: Option<Prev> = None;
    const LIVE_RUNNING: Option<Prev> = Some(Prev {
        deleted: false,
        ended: false,
    });
    const LIVE_ENDED: Option<Prev> = Some(Prev {
        deleted: false,
        ended: true,
    });
    const TRASHED: Option<Prev> = Some(Prev {
        deleted: true,
        ended: false,
    });

    #[test]
    fn classifies_instant_entries() {
        assert_eq!(classify(NEW, false, false, false), Some("entry.created"));
        assert_eq!(
            classify(LIVE_RUNNING, false, false, false),
            Some("entry.updated")
        );
        assert_eq!(
            classify(LIVE_RUNNING, true, false, false),
            Some("entry.deleted")
        );
        assert_eq!(classify(TRASHED, true, false, false), None);
        assert_eq!(
            classify(TRASHED, false, false, false),
            Some("entry.created")
        );
        assert_eq!(classify(NEW, true, false, false), None);
    }

    #[test]
    fn classifies_periods() {
        assert_eq!(classify(NEW, false, false, true), Some("span.started"));
        assert_eq!(classify(NEW, false, true, true), Some("entry.created"));
        assert_eq!(
            classify(LIVE_RUNNING, false, true, true),
            Some("span.stopped")
        );
        assert_eq!(
            classify(LIVE_ENDED, false, true, true),
            Some("entry.updated")
        );
        assert_eq!(
            classify(LIVE_RUNNING, false, false, true),
            Some("entry.updated")
        );
        assert_eq!(
            classify(LIVE_ENDED, true, true, true),
            Some("entry.deleted")
        );
    }

    #[test]
    fn reads_the_hybrid_clock() {
        assert_eq!(
            changed_at("1795600000000-0000-dev1").unwrap().timestamp(),
            1_795_600_000
        );
        assert_eq!(
            changed_at("2026-11-30T20:00:00.000Z").unwrap().timestamp(),
            1_796_068_800
        );
        assert!(changed_at("nope").is_none());
    }

    fn tracker() -> TrackerInfo {
        TrackerInfo {
            id: "t".into(),
            name: "Course".into(),
            icon: Some("🏃".into()),
            span: false,
            fields: vec![
                ("f1".into(), "Distance".into(), Some("km".into())),
                ("f2".into(), "Pente".into(), None),
            ],
        }
    }

    fn row(v: Value) -> Row {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn body_names_measures_and_keeps_the_note_only_when_asked() {
        let r = row(json!({
            "id": "e", "tracker_id": "t", "occurred_at": "2026-11-30T20:00:00.000Z",
            "ended_at": "2026-11-30T20:45:00.000Z", "tz_offset": 60,
            "measures": "{\"f1\":5.2,\"gone\":3}", "note": "Au parc",
        }));
        let now = parse("2026-11-30T21:00:00Z").unwrap();
        let b = body("entry.created", &tracker(), &r, false, now);
        assert_eq!(b["type"], "entry.created");
        assert_eq!(b["data"]["tracker"]["name"], "Course");
        assert_eq!(b["data"]["entry"]["duration_minutes"], 45);
        assert_eq!(
            b["data"]["entry"]["measures"],
            json!([{ "name": "Distance", "unit": "km", "value": 5.2 }])
        );
        assert!(b["data"]["entry"].get("note").is_none());
        let b = body("entry.created", &tracker(), &r, true, now);
        assert_eq!(b["data"]["entry"]["note"], "Au parc");
        // A deleted entry says which one, nothing of its content.
        let b = body("entry.deleted", &tracker(), &r, true, now);
        assert!(b["data"]["entry"].get("note").is_none());
        assert!(b["data"]["entry"].get("measures").is_none());
    }
}
