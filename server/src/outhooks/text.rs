//! The readable message of the chat formats (Discord, Slack, ntfy), in the webhook's language.

use chrono::{DateTime, FixedOffset, Utc};
use serde_json::Value;

/// A short message: a title (the tracker) and a few lines.
#[derive(Debug, PartialEq)]
pub struct Message {
    pub title: String,
    pub lines: Vec<String>,
}

impl Message {
    /// Title and lines on one block, for the services without a title of their own.
    pub fn plain(&self) -> String {
        let mut out = self.title.clone();
        if let Some((first, rest)) = self.lines.split_first() {
            out.push_str(" · ");
            out.push_str(first);
            for l in rest {
                out.push('\n');
                out.push_str(l);
            }
        }
        out
    }
}

fn en(lang: &str) -> bool {
    lang == "en"
}

fn label(kind: &str, lang: &str) -> &'static str {
    match (kind, en(lang)) {
        ("entry.created", false) => "nouvelle saisie",
        ("entry.created", true) => "new entry",
        ("entry.updated", false) => "saisie modifiée",
        ("entry.updated", true) => "entry edited",
        ("entry.deleted", false) => "saisie supprimée",
        ("entry.deleted", true) => "entry deleted",
        ("span.started", false) => "début",
        ("span.started", true) => "started",
        ("span.stopped", false) => "fin",
        ("span.stopped", true) => "ended",
        (_, false) => "test de LifeLog",
        (_, true) => "LifeLog test",
    }
}

/// A human duration: minutes, then hours, then days (never seconds).
pub fn duration(minutes: i64, lang: &str) -> String {
    let m = minutes.max(0);
    let day = if en(lang) { "d" } else { "j" };
    match m {
        0..60 => format!("{m} min"),
        60..1440 if m % 60 == 0 => format!("{} h", m / 60),
        60..1440 => format!("{} h {:02}", m / 60, m % 60),
        _ if m % 1440 < 60 => format!("{} {day}", m / 1440),
        _ => format!("{} {day} {} h", m / 1440, (m % 1440) / 60),
    }
}

fn number(v: f64, lang: &str) -> String {
    let s = format!("{:.2}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.').to_string();
    if en(lang) {
        s
    } else {
        s.replace('.', ",")
    }
}

fn local(iso: &str, offset_min: i64) -> Option<DateTime<FixedOffset>> {
    let t = DateTime::parse_from_rfc3339(iso).ok()?.with_timezone(&Utc);
    let tz = FixedOffset::east_opt((offset_min * 60) as i32)?;
    Some(t.with_timezone(&tz))
}

/// The message for a call body (see [`super::body`]).
pub fn message(body: &Value, lang: &str) -> Message {
    let kind = body["type"].as_str().unwrap_or("test");
    let tracker = &body["data"]["tracker"];
    let entry = &body["data"]["entry"];
    let name = tracker["name"].as_str().unwrap_or("LifeLog");
    let title = match tracker["icon"].as_str().filter(|i| !i.is_empty()) {
        Some(icon) => format!("{icon} {name}"),
        None => name.to_string(),
    };
    let offset = entry["tz_offset"].as_i64().unwrap_or(0);
    let start = entry["occurred_at"].as_str().and_then(|s| local(s, offset));
    let end = entry["ended_at"].as_str().and_then(|s| local(s, offset));
    // European order: day/month, 24-hour clock.
    let mut when = match (start, end) {
        (Some(a), Some(b)) if a.date_naive() == b.date_naive() => {
            format!(
                "{} {} → {}",
                a.format("%d/%m"),
                a.format("%H:%M"),
                b.format("%H:%M")
            )
        }
        (Some(a), Some(b)) => format!("{} → {}", a.format("%d/%m %H:%M"), b.format("%d/%m %H:%M")),
        (Some(a), None) => a.format("%d/%m %H:%M").to_string(),
        _ => String::new(),
    };
    if let Some(m) = entry["duration_minutes"].as_i64() {
        when.push_str(&format!(" ({})", duration(m, lang)));
    }
    let mut lines = vec![if when.is_empty() {
        label(kind, lang).to_string()
    } else {
        format!("{} · {when}", label(kind, lang))
    }];
    let sep = if en(lang) { ": " } else { " : " };
    let measures: Vec<String> = entry["measures"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let v = number(m["value"].as_f64()?, lang);
                    let unit = m["unit"]
                        .as_str()
                        .filter(|u| !u.is_empty())
                        .map(|u| format!(" {u}"))
                        .unwrap_or_default();
                    Some(format!("{}{sep}{v}{unit}", m["name"].as_str()?))
                })
                .collect()
        })
        .unwrap_or_default();
    if !measures.is_empty() {
        lines.push(measures.join(" · "));
    }
    if let Some(note) = entry["note"].as_str() {
        lines.push(format!("📝 {note}"));
    }
    Message { title, lines }
}

/// A sample body for the « Test » button: the tracker, now, nothing else.
pub fn test_body(tracker: &super::TrackerInfo, now: DateTime<Utc>, offset_min: i64) -> Value {
    serde_json::json!({
        "type": "test",
        "timestamp": super::iso(now),
        "data": {
            "tracker": tracker,
            "entry": {
                "id": null,
                "occurred_at": super::iso(now),
                "ended_at": null,
                "tz_offset": offset_min,
                "measures": [],
            },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn durations_are_human() {
        assert_eq!(duration(0, "fr"), "0 min");
        assert_eq!(duration(45, "fr"), "45 min");
        assert_eq!(duration(120, "fr"), "2 h");
        assert_eq!(duration(465, "fr"), "7 h 45");
        assert_eq!(duration(1440 * 2 + 10, "fr"), "2 j");
        assert_eq!(duration(1440 * 2 + 180, "en"), "2 d 3 h");
    }

    #[test]
    fn message_of_a_period_with_measures_and_note() {
        let body = json!({
            "type": "span.stopped",
            "data": {
                "tracker": { "id": "t", "name": "Sommeil", "icon": "😴" },
                "entry": {
                    "occurred_at": "2026-11-29T22:30:00.000Z", "ended_at": "2026-11-30T06:15:00.000Z",
                    "tz_offset": 60, "duration_minutes": 465,
                    "measures": [{ "name": "Qualité", "unit": null, "value": 4.5 }], "note": "Rêve bizarre",
                },
            },
        });
        let m = message(&body, "fr");
        assert_eq!(m.title, "😴 Sommeil");
        assert_eq!(
            m.lines,
            vec![
                "fin · 29/11 23:30 → 30/11 07:15 (7 h 45)",
                "Qualité : 4,5",
                "📝 Rêve bizarre"
            ]
        );
        assert_eq!(
            m.plain(),
            "😴 Sommeil · fin · 29/11 23:30 → 30/11 07:15 (7 h 45)\nQualité : 4,5\n📝 Rêve bizarre"
        );
        let m = message(&body, "en");
        assert_eq!(m.lines[0], "ended · 29/11 23:30 → 30/11 07:15 (7 h 45)");
        assert_eq!(m.lines[1], "Qualité: 4.5");
    }

    #[test]
    fn message_of_an_instant_entry() {
        let body = json!({
            "type": "entry.created",
            "data": {
                "tracker": { "id": "t", "name": "Course", "icon": "🏃" },
                "entry": { "occurred_at": "2026-11-30T17:05:00.000Z", "tz_offset": 60, "measures": [{ "name": "Distance", "unit": "km", "value": 10.0 }] },
            },
        });
        let m = message(&body, "fr");
        assert_eq!(
            m.plain(),
            "🏃 Course · nouvelle saisie · 30/11 18:05\nDistance : 10 km"
        );
        let same_day = json!({ "type": "entry.updated", "data": { "tracker": { "name": "Concert", "icon": "" },
            "entry": { "occurred_at": "2026-11-30T19:00:00Z", "ended_at": "2026-11-30T21:00:00Z", "tz_offset": 0, "duration_minutes": 120 } } });
        assert_eq!(
            message(&same_day, "en").plain(),
            "Concert · entry edited · 30/11 19:00 → 21:00 (2 h)"
        );
        assert_eq!(
            message(&json!({}), "fr").plain(),
            "LifeLog · test de LifeLog"
        );
    }
}
