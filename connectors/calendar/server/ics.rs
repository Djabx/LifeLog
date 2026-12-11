//! Minimal iCalendar (RFC 5545) reader: the events of a calendar, nothing more.
//!
//! Recurring events (RRULE) are read as their first occurrence only, plus any occurrence
//! the calendar lists on its own (RECURRENCE-ID). Shows and concerts rarely repeat.

use chrono::{DateTime, NaiveDate, NaiveDateTime, Offset, TimeZone, Utc};
use chrono_tz::Tz;

#[derive(Debug, Clone, PartialEq)]
pub struct CalEvent {
    pub uid: String,
    /// RECURRENCE-ID as written in the calendar, for an occurrence listed on its own.
    pub recurrence: Option<String>,
    pub summary: String,
    pub location: Option<String>,
    pub start: DateTime<Utc>,
    pub end: Option<DateTime<Utc>>,
    /// Local offset at the start, in minutes (+60 for Paris in winter).
    pub tz_offset: i64,
    pub all_day: bool,
    pub cancelled: bool,
}

impl CalEvent {
    /// What LifeLog writes in the event note: « Title · Place ».
    pub fn note(&self) -> Option<String> {
        let parts: Vec<&str> = [Some(self.summary.as_str()), self.location.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        (!parts.is_empty()).then(|| parts.join(" · ").chars().take(2000).collect())
    }
}

#[derive(Debug, Default)]
pub struct Calendar {
    pub name: Option<String>,
    pub events: Vec<CalEvent>,
}

struct Prop {
    name: String,
    params: Vec<(String, String)>,
    value: String,
}

impl Prop {
    fn param(&self, key: &str) -> Option<&str> {
        self.params
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }
}

/// Joins folded lines (a line starting with a space or a tab continues the previous one).
fn unfold(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(rest) = line.strip_prefix([' ', '\t']) {
            if let Some(last) = out.last_mut() {
                last.push_str(rest);
                continue;
            }
        }
        if !line.is_empty() {
            out.push(line.to_string());
        }
    }
    out
}

fn parse_line(line: &str) -> Option<Prop> {
    // The value starts at the first ':' outside double quotes.
    let mut quoted = false;
    let mut split = None;
    for (i, c) in line.char_indices() {
        match c {
            '"' => quoted = !quoted,
            ':' if !quoted => {
                split = Some(i);
                break;
            }
            _ => {}
        }
    }
    let i = split?;
    let (head, value) = (&line[..i], &line[i + 1..]);
    let mut parts = Vec::new();
    let mut cur = String::new();
    quoted = false;
    for c in head.chars() {
        match c {
            '"' => quoted = !quoted,
            ';' if !quoted => parts.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    parts.push(cur);
    let name = parts.remove(0).to_ascii_uppercase();
    let params = parts
        .into_iter()
        .filter_map(|p| {
            let (k, v) = p.split_once('=')?;
            Some((k.to_ascii_uppercase(), v.to_string()))
        })
        .collect();
    Some(Prop {
        name,
        params,
        value: value.to_string(),
    })
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n' | 'N') => out.push('\n'),
                Some(o) => out.push(o),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// A date or date-time property, with the time zone to use for floating times.
fn parse_time(p: &Prop, default_tz: Tz) -> Option<(DateTime<Utc>, i64, bool)> {
    let v = p.value.trim();
    let tz = p
        .param("TZID")
        .and_then(|t| t.trim_start_matches('/').parse::<Tz>().ok())
        .unwrap_or(default_tz);
    let offset = |at: DateTime<Utc>| {
        i64::from(
            tz.offset_from_utc_datetime(&at.naive_utc())
                .fix()
                .local_minus_utc()
                / 60,
        )
    };
    if p.param("VALUE")
        .is_some_and(|x| x.eq_ignore_ascii_case("DATE"))
        || v.len() == 8
    {
        let d = NaiveDate::parse_from_str(v, "%Y%m%d").ok()?;
        let at = tz
            .from_local_datetime(&d.and_hms_opt(0, 0, 0)?)
            .earliest()?
            .with_timezone(&Utc);
        return Some((at, offset(at), true));
    }
    if let Some(utc) = v.strip_suffix(['Z', 'z']) {
        let at = NaiveDateTime::parse_from_str(utc, "%Y%m%dT%H%M%S")
            .ok()?
            .and_utc();
        return Some((at, offset(at), false));
    }
    let local = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S").ok()?;
    let at = tz
        .from_local_datetime(&local)
        .earliest()?
        .with_timezone(&Utc);
    Some((at, offset(at), false))
}

/// Reads the events of an iCalendar text. `default_tz` applies to floating times and to
/// all-day events, unless the calendar names its own time zone (X-WR-TIMEZONE).
pub fn parse(text: &str, default_tz: Tz) -> Calendar {
    let lines: Vec<Prop> = unfold(text).iter().filter_map(|l| parse_line(l)).collect();
    let mut cal = Calendar::default();
    let mut tz = default_tz;
    for p in &lines {
        match p.name.as_str() {
            "X-WR-CALNAME" => cal.name = Some(unescape(&p.value)).filter(|s| !s.trim().is_empty()),
            "X-WR-TIMEZONE" => {
                if let Ok(t) = p.value.trim().parse::<Tz>() {
                    tz = t;
                }
            }
            _ => {}
        }
    }
    let mut depth: Vec<String> = Vec::new();
    let mut cur: Vec<&Prop> = Vec::new();
    for p in &lines {
        match p.name.as_str() {
            "BEGIN" => {
                depth.push(p.value.trim().to_ascii_uppercase());
                if depth.last().map(String::as_str) == Some("VEVENT") {
                    cur.clear();
                }
            }
            "END" => {
                if depth.pop().as_deref() == Some("VEVENT") {
                    if let Some(e) = build(&cur, tz) {
                        cal.events.push(e);
                    }
                    cur.clear();
                }
            }
            _ if depth.last().map(String::as_str) == Some("VEVENT") => cur.push(p),
            _ => {}
        }
    }
    cal
}

fn build(props: &[&Prop], tz: Tz) -> Option<CalEvent> {
    let get = |n: &str| props.iter().find(|p| p.name == n).copied();
    let uid = get("UID")?.value.trim().to_string();
    if uid.is_empty() {
        return None;
    }
    let (start, tz_offset, all_day) = parse_time(get("DTSTART")?, tz)?;
    let end = get("DTEND")
        .and_then(|p| parse_time(p, tz))
        .map(|(e, _, _)| e)
        .filter(|e| *e > start);
    Some(CalEvent {
        uid,
        recurrence: get("RECURRENCE-ID").map(|p| p.value.trim().to_string()),
        summary: get("SUMMARY")
            .map(|p| unescape(&p.value))
            .unwrap_or_default(),
        location: get("LOCATION")
            .map(|p| unescape(&p.value))
            .filter(|s| !s.trim().is_empty()),
        start,
        end,
        tz_offset,
        all_day,
        cancelled: get("STATUS").is_some_and(|p| p.value.trim().eq_ignore_ascii_case("CANCELLED")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Nos spectacles\r\nX-WR-TIMEZONE:Europe/Paris\r\nBEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:abc-1\r\nDTSTART;TZID=Europe/Paris:20261212T200000\r\nDTEND;TZID=Europe/Paris:20261212T224500\r\nSUMMARY:Le Roi Lion\r\nLOCATION:Théâtre Mogador\\, Paris\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:abc-2\r\nDTSTART;VALUE=DATE:20270414\r\nDTEND;VALUE=DATE:20270418\r\nSUMMARY:Festival de Bourges avec un titre trè\r\n s long\r\nSTATUS:CANCELLED\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:abc-3\r\nDTSTART:20260704T193000Z\r\nSUMMARY:Muse\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:20260704T193000Z\r\nSUMMARY:No uid\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    #[test]
    fn reads_events() {
        let cal = parse(SAMPLE, chrono_tz::UTC);
        assert_eq!(cal.name.as_deref(), Some("Nos spectacles"));
        assert_eq!(cal.events.len(), 3);
        let e = &cal.events[0];
        assert_eq!(e.uid, "abc-1");
        assert_eq!(e.start.to_rfc3339(), "2026-12-12T19:00:00+00:00");
        assert_eq!(e.end.unwrap().to_rfc3339(), "2026-12-12T21:45:00+00:00");
        assert_eq!(e.tz_offset, 60);
        assert_eq!(
            e.note().as_deref(),
            Some("Le Roi Lion · Théâtre Mogador, Paris")
        );
        let f = &cal.events[1];
        assert!(f.all_day && f.cancelled);
        assert_eq!(f.summary, "Festival de Bourges avec un titre très long");
        // All-day: midnight in the calendar's time zone.
        assert_eq!(f.start.to_rfc3339(), "2027-04-13T22:00:00+00:00");
        assert_eq!(f.tz_offset, 120);
        let g = &cal.events[2];
        assert_eq!(g.start.to_rfc3339(), "2026-07-04T19:30:00+00:00");
        assert_eq!(g.tz_offset, 120);
        assert_eq!(g.note().as_deref(), Some("Muse"));
    }
}
