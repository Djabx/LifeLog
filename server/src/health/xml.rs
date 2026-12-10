//! `export.xml` as a stream of `Record` and `Workout` elements.

use anyhow::{anyhow, Result};
use chrono::{DateTime, SecondsFormat, Utc};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::io::BufRead;

#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub r#type: String,
    pub source: String,
    pub unit: String,
    /// ISO instants.
    pub start: String,
    pub end: String,
    /// Offset of the start in minutes (+60 for Paris in winter).
    pub tz: i32,
    /// As written: a number for quantities, an identifier for categories.
    pub value: Option<String>,
    /// Local date (yyyy-mm-dd) of the start, as the person lived it.
    pub day: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Workout {
    pub activity: String,
    pub source: String,
    pub start: String,
    pub end: String,
    pub tz: i32,
    pub day: String,
    pub duration_min: Option<f64>,
    pub distance_km: Option<f64>,
    pub energy_kcal: Option<f64>,
}

pub enum Item {
    Record(Record),
    Workout(Workout),
}

/// « 2026-12-03 21:40:00 +0100 » → instant, offset in minutes and local day.
pub fn parse_apple_date(s: &str) -> Option<(String, i32, String)> {
    let s = s.trim();
    let d = DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S %z")
        .or_else(|_| DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z"))
        .ok()?;
    let tz = d.offset().local_minus_utc() / 60;
    Some((
        d.with_timezone(&Utc)
            .to_rfc3339_opts(SecondsFormat::Millis, true),
        tz,
        d.format("%Y-%m-%d").to_string(),
    ))
}

fn scaled(v: Option<&str>, unit: Option<&str>, table: &[(&str, f64)]) -> Option<f64> {
    let n: f64 = v.filter(|v| !v.is_empty())?.parse().ok()?;
    let f = table.iter().find(|(u, _)| Some(*u) == unit)?.1;
    n.is_finite().then_some(n * f)
}

const KM: [(&str, f64); 4] = [
    ("km", 1.0),
    ("m", 0.001),
    ("mi", 1.609344),
    ("ft", 0.0003048),
];
const MIN: [(&str, f64); 4] = [("min", 1.0), ("s", 1.0 / 60.0), ("h", 60.0), ("hr", 60.0)];
const KCAL: [(&str, f64); 4] = [
    ("kcal", 1.0),
    ("Cal", 1.0),
    ("kJ", 1.0 / 4.184),
    ("cal", 0.001),
];

fn attrs(e: &BytesStart) -> std::collections::HashMap<String, String> {
    e.attributes()
        .flatten()
        .filter_map(|a| {
            let k = a.key.as_ref().to_string();
            let v = a
                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                .ok()?
                .to_string();
            Some((k, v))
        })
        .collect()
}

struct Open {
    w: Workout,
    dist: Option<f64>,
    energy: Option<f64>,
}

fn start_workout(a: &std::collections::HashMap<String, String>) -> Option<Open> {
    let (start, tz, day) = parse_apple_date(a.get("startDate")?)?;
    let end = a
        .get("endDate")
        .and_then(|e| parse_apple_date(e))
        .map_or_else(|| start.clone(), |e| e.0);
    let g = |k: &str| a.get(k).map(String::as_str);
    Some(Open {
        w: Workout {
            activity: a.get("workoutActivityType")?.clone(),
            source: a.get("sourceName").cloned().unwrap_or_default(),
            start,
            end,
            tz,
            day,
            duration_min: scaled(
                g("duration"),
                Some(g("durationUnit").unwrap_or("min")),
                &MIN,
            ),
            distance_km: scaled(g("totalDistance"), g("totalDistanceUnit"), &KM),
            energy_kcal: scaled(g("totalEnergyBurned"), g("totalEnergyBurnedUnit"), &KCAL),
        },
        dist: None,
        energy: None,
    })
}

fn record(a: &std::collections::HashMap<String, String>) -> Option<Record> {
    let (start, tz, day) = parse_apple_date(a.get("startDate")?)?;
    let end = a
        .get("endDate")
        .and_then(|e| parse_apple_date(e))
        .map_or_else(|| start.clone(), |e| e.0);
    Some(Record {
        r#type: a.get("type").filter(|t| !t.is_empty())?.clone(),
        source: a.get("sourceName").cloned().unwrap_or_default(),
        unit: a.get("unit").cloned().unwrap_or_default(),
        start,
        end,
        tz,
        value: a.get("value").cloned(),
        day,
    })
}

/// Reads the whole stream, calling `on` for each `Record` and `Workout`. Returns how many.
pub fn read(input: impl BufRead, mut on: impl FnMut(Item)) -> Result<u64> {
    let mut reader = Reader::from_reader(input);
    let mut buf = Vec::new();
    let mut open: Option<Open> = None;
    let mut count = 0u64;
    let mut root = false;
    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|e| anyhow!("export.xml: {e}"))?
        {
            Event::Eof => break,
            Event::Start(e) if e.name().as_ref() == "HealthData" => root = true,
            Event::Empty(e) if e.name().as_ref() == "HealthData" => root = true,
            Event::Start(e) => element(&e, false, &mut open, &mut count, &mut on),
            // A self-closing element has no end tag.
            Event::Empty(e) => element(&e, true, &mut open, &mut count, &mut on),
            Event::End(e) if e.name().as_ref() == "Workout" => {
                finish(&mut open, &mut count, &mut on)
            }
            _ => {}
        }
        buf.clear();
    }
    if !root {
        return Err(anyhow!("not an Apple Health export"));
    }
    Ok(count)
}

fn element(
    e: &BytesStart,
    empty: bool,
    open: &mut Option<Open>,
    count: &mut u64,
    on: &mut impl FnMut(Item),
) {
    match e.name().as_ref() {
        "Record" => {
            if let Some(r) = record(&attrs(e)) {
                *count += 1;
                on(Item::Record(r));
            }
        }
        "Workout" => {
            *open = start_workout(&attrs(e));
            if empty {
                finish(open, count, on);
            }
        }
        "WorkoutStatistics" => {
            if let Some(o) = open.as_mut() {
                let a = attrs(e);
                let t = a.get("type").map(String::as_str).unwrap_or("");
                let g = |k: &str| a.get(k).map(String::as_str);
                if t.starts_with("HKQuantityTypeIdentifierDistance") && o.dist.is_none() {
                    o.dist = scaled(g("sum"), g("unit"), &KM);
                } else if t == "HKQuantityTypeIdentifierActiveEnergyBurned" && o.energy.is_none() {
                    o.energy = scaled(g("sum"), g("unit"), &KCAL);
                }
            }
        }
        _ => {}
    }
}

fn finish(open: &mut Option<Open>, count: &mut u64, on: &mut impl FnMut(Item)) {
    if let Some(mut o) = open.take() {
        o.w.distance_km = o.w.distance_km.or(o.dist);
        o.w.energy_kcal = o.w.energy_kcal.or(o.energy);
        *count += 1;
        on(Item::Workout(o.w));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_dates_with_their_offset() {
        let (iso, tz, day) = parse_apple_date("2026-12-03 21:40:00 +0100").unwrap();
        assert_eq!(
            (iso.as_str(), tz, day.as_str()),
            ("2026-12-03T20:40:00.000Z", 60, "2026-12-03")
        );
        assert_eq!(
            parse_apple_date("2026-07-01 00:30:00 -0530").unwrap().1,
            -330
        );
        assert!(parse_apple_date("nope").is_none());
    }

    #[test]
    fn reads_records_and_workouts_whatever_the_markup() {
        let xml = r#"<?xml version="1.0"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>
<HealthData>
 <ExportDate value="x"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Alex&apos;s iPhone" unit="count" startDate="2026-12-03 10:00:00 +0100" endDate="2026-12-03 10:05:00 +0100" value="120"/>
 <Record type="" startDate="2026-12-03 10:00:00 +0100"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 18:30:00 +0100">
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5000" unit="m"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="300" unit="kcal"/>
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeYoga" duration="1800" durationUnit="s" startDate="2026-12-04 08:00:00 +0100" endDate="2026-12-04 08:30:00 +0100"/>
</HealthData>"#;
        let mut items = Vec::new();
        let n = read(xml.as_bytes(), |i| items.push(i)).unwrap();
        assert_eq!(n, 3);
        assert!(read("hello".as_bytes(), |_| {}).is_err());
        let Item::Record(r) = &items[0] else { panic!() };
        assert_eq!(
            (r.source.as_str(), r.value.as_deref(), r.tz),
            ("Alex's iPhone", Some("120"), 60)
        );
        let Item::Workout(w) = &items[1] else {
            panic!()
        };
        assert_eq!(
            (w.distance_km, w.energy_kcal, w.duration_min),
            (Some(5.0), Some(300.0), Some(30.0))
        );
        let Item::Workout(y) = &items[2] else {
            panic!()
        };
        assert_eq!(y.duration_min, Some(30.0));
    }
}
