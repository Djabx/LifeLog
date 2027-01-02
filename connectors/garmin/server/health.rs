//! What Garmin measures day after day (ADR 0087): the nights, the steps, the weight and the resting
//! heart rate. Each is a stream of its own, like a kind of activity.
//!
//! The recent days come first, then the past, one stretch of days at a time, each one written with
//! where it stopped in the link's `state`: a long history goes on at the next reading if this one is
//! cut short. A night or a day may still change when the watch syncs late: the last days are read
//! again, and an event whose figures changed is updated (its note stays).

use super::{moment, overlap_start, round, status_of, unchanged, wants_all, Api, ID, PAUSE};
use crate::accounts::{Account, Link};
use crate::connector::{self, event_row, EventInput, Known, NewEvent};
use crate::db::{ChangeSet, Row};
use crate::error::coded;
use crate::units;
use crate::AppState;
use anyhow::Result;
use chrono::{DateTime, Days, Months, NaiveDate, NaiveDateTime, NaiveTime, Offset, TimeZone, Utc};
use serde_json::{json, Value};

/// The history ends where Garmin has had nothing for this long (a watch left in a drawer).
const EMPTY_DAYS: u64 = 730;
/// No Garmin watch counted steps before that.
const FIRST_YEAR: i32 = 2006;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Sleep,
    Steps,
    Weight,
    HeartRate,
}

impl Kind {
    /// The stream's `what`, unless it is a kind of activity.
    pub fn of(what: &str) -> Option<Kind> {
        Some(match what {
            "sleep" => Kind::Sleep,
            "steps" => Kind::Steps,
            "weight" => Kind::Weight,
            "resting_heart_rate" => Kind::HeartRate,
            _ => return None,
        })
    }

    fn key(self) -> &'static str {
        match self {
            Kind::Sleep => "sleep",
            Kind::Steps => "steps",
            Kind::Weight => "weight",
            Kind::HeartRate => "resting_heart_rate",
        }
    }

    /// The most days asked for at once: Garmin refuses more than 31 for the nights and a year for
    /// the daily summaries, and says nothing for the weight.
    fn stretch(self) -> u64 {
        match self {
            Kind::Sleep | Kind::Weight => 31,
            Kind::Steps | Kind::HeartRate => 360,
        }
    }

    /// The unit of the value, then the units of the fields that take it, with the decimals kept.
    fn units(self) -> (&'static str, &'static [(&'static str, i32)]) {
        match self {
            Kind::Sleep => ("s", &[("min", 0), ("h", 2), ("s", 0)]),
            Kind::Steps => ("{steps}", &[("{steps}", 0)]),
            Kind::Weight => ("kg", &[("kg", 2), ("[lb_av]", 1)]),
            Kind::HeartRate => ("/min", &[("/min", 0)]),
        }
    }
}

/// One night, one day or one weighing.
#[derive(Debug, Clone, PartialEq)]
struct Reading {
    uid: String,
    start_ms: i64,
    end_ms: Option<i64>,
    /// Minutes between the local time and UTC, when Garmin says it.
    offset: Option<i64>,
    /// Seconds asleep, steps, kilograms or beats per minute.
    value: Option<f64>,
}

impl Reading {
    /// Changes when Garmin corrects the figures.
    fn print(&self) -> String {
        json!([self.start_ms, self.end_ms, self.value]).to_string()
    }
}

/// A moment as Garmin writes it: in milliseconds, or in ISO 8601, with or without a zone.
fn instant(v: &Value) -> Option<i64> {
    if let Some(ms) = v.as_f64() {
        return Some(ms as i64);
    }
    let s = v.as_str()?;
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.timestamp_millis())
        .or_else(|_| {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
                .map(|d| d.and_utc().timestamp_millis())
        })
        .ok()
        .or_else(|| moment(v))
}

fn offset(local: Option<i64>, utc: i64) -> Option<i64> {
    local
        .map(|l| (l - utc) / 60_000)
        .filter(|m| m.abs() <= 14 * 60)
}

fn night(v: &Value) -> Option<Reading> {
    let start = instant(&v["sleepStartTimestampGMT"])?;
    let end = instant(&v["sleepEndTimestampGMT"]).filter(|e| *e > start)?;
    Some(Reading {
        uid: format!("sleep:{}", v["calendarDate"].as_str()?),
        start_ms: start,
        end_ms: Some(end),
        offset: offset(instant(&v["sleepStartTimestampLocal"]), start),
        value: v["sleepTimeSeconds"].as_f64().filter(|s| *s > 0.0),
    })
}

fn weighing(v: &Value) -> Option<Reading> {
    let local = instant(&v["date"]);
    let at = instant(&v["timestampGMT"]).or(local)?;
    let weight = v["weight"].as_f64().filter(|w| *w > 0.0)?;
    Some(Reading {
        uid: format!("weight:{at}"),
        start_ms: at,
        end_ms: None,
        offset: offset(local, at),
        // Documented in kilograms, but Garmin Connect itself counts in grams.
        value: Some(if weight > 1000.0 { weight / 1000.0 } else { weight }),
    })
}

/// A figure for a whole day, at noon (like the days of an Apple Health import).
fn whole_day(kind: Kind, v: &Value, tz: chrono_tz::Tz) -> Option<(NaiveDate, Reading)> {
    let day: NaiveDate = v["calendarDate"].as_str()?.parse().ok()?;
    let figure = match kind {
        Kind::Steps => &v["movement"]["steps"]["value"],
        _ => &v["heartRate"]["restingValue"],
    };
    let noon = tz
        .from_local_datetime(&day.and_time(NaiveTime::from_hms_opt(12, 0, 0)?))
        .earliest()?;
    let reading = Reading {
        uid: format!("{}:{day}", kind.key()),
        start_ms: noon.timestamp_millis(),
        end_ms: None,
        offset: Some(i64::from(noon.offset().fix().local_minus_utc() / 60)),
        // A watch left on the table.
        value: Some(figure.as_f64().filter(|n| *n > 0.0)?),
    };
    Some((day, reading))
}

/// What Garmin has between two days, both included.
async fn fetch(
    api: &Api<'_>,
    kind: Kind,
    from: NaiveDate,
    to: NaiveDate,
    today: NaiveDate,
) -> Result<Vec<Reading>> {
    tokio::time::sleep(PAUSE).await;
    let range = [("startDate", from.to_string()), ("endDate", to.to_string())];
    let wrong = || coded("garmin.format", "Garmin gave something else than days");
    Ok(match kind {
        Kind::Sleep => api
            .list("sleep-service/sleep/dailySleepSummariesByDate", &range)
            .await?
            .iter()
            .filter_map(night)
            .collect(),
        Kind::Weight => {
            let path = format!("weight-service/weight/range/{from}/{to}");
            let v = api.json(&path, &[("includeAll", "true".into())]).await?;
            let days = v["dailyWeightSummaries"].as_array().ok_or_else(wrong)?;
            days.iter()
                .flat_map(|d| match d["allWeightMetrics"].as_array() {
                    Some(all) if !all.is_empty() => all.iter().collect(),
                    _ => vec![&d["latestWeight"]],
                })
                .filter_map(weighing)
                .collect()
        }
        Kind::Steps | Kind::HeartRate => {
            let v = api
                .json("usersummary-service/v2/dailysummaries", &range)
                .await?;
            let tz = api.state.config.timezone;
            v["data"]
                .as_array()
                .ok_or_else(wrong)?
                .iter()
                .filter_map(|d| whole_day(kind, d, tz))
                // Today is not over.
                .filter(|(day, _)| *day < today)
                .map(|(_, r)| r)
                .collect()
        }
    })
}

/// The value for the fields of a tile: it goes to the first one in a unit of its own.
fn measures(kind: Kind, value: Option<f64>, units: &[String]) -> Vec<Option<f64>> {
    let mut out = vec![None; units.len()];
    let (from, taken) = kind.units();
    let taker = units.iter().enumerate().find_map(|(i, u)| {
        // Steps are a bare count: a tile made by the app gives them no unit.
        if kind == Kind::Steps && u.trim().is_empty() {
            return Some((i, 1.0, 0));
        }
        let (_, digits) = taken.iter().find(|(unit, _)| units::same(unit, u))?;
        Some((i, units::factor(from, u)?, *digits))
    });
    if let Some((i, k, digits)) = taker {
        out[i] = value.map(|v| round(v * k, digits));
    }
    out
}

/// The event of a corrected reading, from the one that is there: its note, its other measures and
/// the sources it was brought together with stay.
fn corrected(old: &Row, new: &Row, periods: bool) -> Option<Row> {
    let object = |r: &Row, k: &str| -> serde_json::Map<String, Value> {
        r.get(k)
            .and_then(Value::as_str)
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default()
    };
    let (mut source, print) = (object(old, "source"), object(new, "source"));
    if !old["deleted_at"].is_null() || source.get("h") == print.get("h") {
        return None;
    }
    source.extend(print);
    let mut measures = object(old, "measures");
    measures.extend(object(new, "measures"));
    let mut row = old.clone();
    row.insert("source".into(), json!(Value::Object(source).to_string()));
    if !measures.is_empty() {
        let text = Value::Object(measures).to_string();
        row.insert("measures".into(), json!(text));
    }
    let when = ["occurred_at", "tz_offset", "updated_at", "device_id"];
    // A day or a weighing has no end: one that the person or another source gave stays.
    let ends = periods && !new["ended_at"].is_null();
    for k in when.into_iter().chain(ends.then_some("ended_at")) {
        row.insert(k.into(), new[k].clone());
    }
    Some(row)
}

struct Target {
    fields: Vec<String>,
    units: Vec<String>,
    periods: bool,
}

/// What to do with readings.
#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// The recent days: new events (they call the webhooks), and corrected ones.
    Recent,
    /// The past, read for the first time.
    Past,
    /// The history asked again (ADR 0098): only what the events already there lack.
    Complete,
}

/// Writes readings to a link's tile: the new ones, and those that Garmin corrected.
async fn write(
    state: &AppState,
    link: &Link,
    kind: Kind,
    to: &Target,
    readings: &[Reading],
    mode: Mode,
) -> Result<(u32, u32)> {
    let known: Known = state.db.known_events(&link.user_id, &link.tile_id).await?;
    let (mut new, mut there) = (vec![], vec![]);
    for r in readings {
        let id = known.id_of(ID, &r.uid, super::event_id(&link.tile_id, &r.uid));
        let source = json!({ "garmin": kind.key(), "uid": r.uid, "h": r.print() });
        let mut row = event_row(
            state,
            &EventInput {
                tile: &link.tile_id,
                id: &id,
                at_ms: r.start_ms,
                fields: &to.fields,
                measures: &measures(kind, r.value, &to.units),
                note: "",
                source: &source,
            },
        );
        row.insert("note".into(), Value::Null);
        if let Some(offset) = r.offset {
            row.insert("tz_offset".into(), json!(offset));
        }
        let end = r.end_ms.and_then(DateTime::from_timestamp_millis);
        if let Some(end) = end.filter(|_| to.periods) {
            row.insert("ended_at".into(), json!(crate::iso(end)));
        }
        if known.contains(&id) {
            there.push((id, row));
        } else {
            new.push(NewEvent { id, row });
        }
    }
    if mode == Mode::Complete {
        let rows = there.iter().map(|(id, row)| (id.as_str(), row));
        connector::complete(state, &link.user_id, rows).await?;
        return Ok((0, 0));
    }
    let mut changes = ChangeSet::default();
    for chunk in there.chunks(500) {
        let ids: Vec<String> = chunk.iter().map(|(id, _)| id.clone()).collect();
        let old = state.db.events_by_ids(&link.user_id, &ids).await?;
        let rows = chunk.iter().filter_map(|(id, row)| {
            old.get(id).and_then(|old| corrected(old, row, to.periods))
        });
        changes.event.extend(rows);
    }
    if !changes.is_empty() {
        state.db.apply_with(&link.user_id, &changes, false).await?;
    }
    let notify = mode == Mode::Recent;
    connector::append(state, &link.user_id, &link.tile_id, new, notify).await
}

#[derive(Debug, Default)]
pub struct Counts {
    pub read: usize,
    pub added: u32,
    pub erased: u32,
}

/// Reads one link: the days since the last reading, then what is left of the past.
pub async fn read(
    api: &Api<'_>,
    account: &Account,
    links: &[Link],
    link: &Link,
    kind: Kind,
    counts: &mut Counts,
) -> Result<()> {
    let state = api.state;
    let (fields, units) = state
        .db
        .tile_field_units(&account.user_id, &link.tile_id)
        .await?
        .into_iter()
        .unzip();
    let to = Target {
        fields,
        units,
        periods: state
            .db
            .garmin_periods(&account.user_id, &link.tile_id)
            .await?,
    };
    let before = counts.added;
    let result = stretches(api, account, links, link, kind, &to, counts).await;
    if counts.added > before {
        // Apple Health may have brought the same nights.
        let tiles = [link.tile_id.clone()];
        let merged = crate::dedupe::merge_duplicates(state, &account.user_id, Some(&tiles)).await;
        if let Err(e) = merged {
            tracing::warn!("garmin: merging duplicates: {e:#}");
        }
    }
    result
}

async fn stretches(
    api: &Api<'_>,
    account: &Account,
    links: &[Link],
    link: &Link,
    kind: Kind,
    to: &Target,
    counts: &mut Counts,
) -> Result<()> {
    let state = api.state;
    let today = Utc::now().with_timezone(&state.config.timezone).date_naive();
    let day = |k: &str| -> Option<NaiveDate> { link.state[k].as_str()?.parse().ok() };
    let since = day("since");
    // The past is read down from here (`None`: it is all there).
    let mut back = if since.is_some() { day("back") } else { Some(today) };
    let mut empty = link.state["empty"].as_u64().unwrap_or(0);
    // Reads up to a day, and says whether the link is still the one being read.
    let mut stretch = async |from: NaiveDate, until: NaiveDate, mode: Mode| -> Result<Option<usize>> {
        let readings = fetch(api, kind, from, until, today).await?;
        if !state.db.link_unchanged(link).await? {
            return Ok(None);
        }
        let (added, erased) = write(state, link, kind, to, &readings, mode).await?;
        counts.read += readings.len();
        counts.added += added;
        counts.erased += erased;
        Ok(Some(readings.len()))
    };
    if let Some(mut from) = overlap_start(link) {
        while from <= today {
            let until = (from + Days::new(kind.stretch() - 1)).min(today);
            if stretch(from, until, Mode::Recent).await?.is_none() {
                return Ok(());
            }
            from = until + Days::new(1);
        }
    }
    let save = async |back: Option<NaiveDate>, empty: u64, reset: &Value| {
        let mut now = json!({ "since": today.to_string(), "back": back.map(|d| d.to_string()), "empty": empty });
        if !reset.is_null() {
            now["reset"] = reset.clone();
        }
        state.db.save_connector_link_state(link, &now).await
    };
    if since.is_some() {
        save(back, empty, &link.state["reset"]).await?;
    }
    let first = NaiveDate::from_ymd_opt(FIRST_YEAR, 1, 1).unwrap_or(today - Months::new(240));
    // One stretch of the past, and what is left after it. `None`: the link changed.
    let mut step = async |until: NaiveDate, empty: u64, mode: Mode| -> Result<Option<(Option<NaiveDate>, u64)>> {
        let from = until - Days::new(kind.stretch() - 1);
        let found = match stretch(from, until, mode).await {
            Ok(Some(n)) => n,
            Ok(None) => return Ok(None),
            // Days before the account was made, for all we know: the recent ones did answer.
            Err(e) if until < today && status_of(&e).is_some_and(|s| [400, 404].contains(&s)) => {
                tracing::info!("garmin: no {} before {until}: {e:#}", kind.key());
                0
            }
            Err(e) => return Err(e),
        };
        let empty = if found == 0 { empty + kind.stretch() } else { 0 };
        let back = Some(from - Days::new(1)).filter(|d| *d >= first && empty < EMPTY_DAYS);
        Ok(Some((back, empty)))
    };
    while let Some(until) = back {
        let Some(next) = step(until, empty, Mode::Past).await? else {
            return Ok(());
        };
        (back, empty) = next;
        // Another stream was ticked meanwhile: it comes first, the past goes on after it.
        if !save(back, empty, &link.state["reset"]).await? || !unchanged(state, account, links).await? {
            return Ok(());
        }
    }
    // The history asked again has a walk of its own, which goes on from where it was cut short.
    let reset = &link.state["reset"];
    let mut again = wants_all(link).then(|| {
        let until = reset["until"].as_str().and_then(|d| d.parse().ok());
        (until.unwrap_or(today), reset["empty"].as_u64().unwrap_or(0))
    });
    while let Some((until, none)) = again {
        let Some((left, none)) = step(until, none, Mode::Complete).await? else {
            return Ok(());
        };
        again = left.map(|d| (d, none));
        let rest = left.map_or(Value::Null, |d| json!({ "until": d.to_string(), "empty": none }));
        if !save(None, empty, &rest).await? || !unchanged(state, account, links).await? {
            return Ok(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(kind: Kind, v: f64, units: &[&str]) -> Vec<Option<f64>> {
        let units: Vec<String> = units.iter().map(|u| u.to_string()).collect();
        measures(kind, Some(v), &units)
    }

    #[test]
    fn a_moment_is_read_in_any_of_its_forms() {
        for v in [
            json!(1_796_108_400_000_i64),
            json!("2026-12-01T07:00:00Z"),
            json!("2026-12-01T07:00:00.0"),
            json!("2026-12-01 07:00:00"),
        ] {
            assert_eq!(instant(&v), Some(1_796_108_400_000), "{v}");
        }
        assert_eq!((instant(&Value::Null), instant(&json!("soon"))), (None, None));
    }

    #[test]
    fn a_value_goes_to_the_first_field_in_its_unit() {
        assert_eq!(put(Kind::Sleep, 27_000.0, &["★", "h", "min"]), [None, Some(7.5), None]);
        assert_eq!(put(Kind::Steps, 9000.0, &["km", ""]), [None, Some(9000.0)]);
        assert_eq!(put(Kind::Weight, 70.0, &["lb"]), [Some(154.3)]);
        assert_eq!(put(Kind::HeartRate, 52.0, &["kg"]), [None]);
        // The codes that the unit picker writes.
        assert_eq!(put(Kind::Steps, 9000.0, &["{steps}"]), [Some(9000.0)]);
        assert_eq!(put(Kind::Weight, 70.0, &["[lb_av]"]), [Some(154.3)]);
        assert_eq!(put(Kind::HeartRate, 52.0, &["/min"]), [Some(52.0)]);
    }

    #[test]
    fn a_night_without_an_end_is_left_out() {
        let mut v = json!({ "calendarDate": "2026-12-01", "sleepStartTimestampGMT": 5000 });
        assert_eq!(night(&v), None);
        v["sleepEndTimestampGMT"] = json!(4000);
        assert_eq!(night(&v), None);
        v["sleepEndTimestampGMT"] = json!(9000);
        assert_eq!(night(&v).unwrap().end_ms, Some(9000));
    }

    #[test]
    fn a_correction_keeps_what_the_person_and_other_sources_added() {
        let row = |v: Value| -> Row { serde_json::from_value(v).unwrap() };
        let old = row(json!({
            "id": "e", "note": "Mine", "deleted_at": null, "ended_at": "x",
            "measures": "{\"v\":1,\"mine\":2}",
            "source": "{\"garmin\":\"steps\",\"uid\":\"u\",\"h\":\"1\",\"also\":[\"a\"]}",
        }));
        let new = |h: &str| {
            row(json!({
                "id": "e", "note": null, "occurred_at": "t", "tz_offset": 0, "ended_at": null,
                "updated_at": "u", "device_id": "server", "measures": "{\"v\":3}",
                "source": json!({ "garmin": "steps", "uid": "u", "h": h }).to_string(),
            }))
        };
        assert_eq!(corrected(&old, &new("1"), false), None);
        let row = corrected(&old, &new("2"), true).unwrap();
        let read = |k: &str| -> Value { serde_json::from_str(row[k].as_str().unwrap()).unwrap() };
        assert_eq!(read("measures"), json!({ "v": 3, "mine": 2 }));
        assert_eq!(
            read("source"),
            json!({ "garmin": "steps", "uid": "u", "h": "2", "also": ["a"] })
        );
        assert_eq!((&row["note"], &row["ended_at"]), (&json!("Mine"), &json!("x")));
    }
}
