//! Turns what the file holds into entries: the first pass counts the types (`Scanner`), the
//! second keeps the ones the person selected (`Collector`).

use super::catalog::*;
use super::xml::{Item, Record, Workout};
use chrono::DateTime;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TypeSummary {
    pub key: String,
    pub count: u64,
    pub first: String,
    pub last: String,
    pub sources: Vec<String>,
    /// Raw unit of the samples, for quantities.
    pub unit: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct Scan {
    pub total: u64,
    pub sources: Vec<String>,
    pub types: Vec<TypeSummary>,
}

#[derive(Default)]
pub struct Scanner {
    types: HashMap<String, (TypeSummary, BTreeSet<String>)>,
    sources: BTreeSet<String>,
    total: u64,
}

impl Scanner {
    pub fn add(&mut self, item: &Item) {
        match item {
            Item::Record(r) => {
                if let Some((k, _)) = key_of_record(&r.r#type) {
                    self.count(k, &r.start, &r.source, &r.unit)
                }
            }
            Item::Workout(w) => self.count(workout_key(&w.activity), &w.start, &w.source, ""),
        }
    }

    fn count(&mut self, key: String, at: &str, source: &str, unit: &str) {
        self.total += 1;
        if !source.is_empty() {
            self.sources.insert(source.into());
        }
        let (t, src) = self.types.entry(key.clone()).or_insert_with(|| {
            (
                TypeSummary {
                    key,
                    count: 0,
                    first: at.into(),
                    last: at.into(),
                    sources: vec![],
                    unit: unit.into(),
                },
                BTreeSet::new(),
            )
        });
        t.count += 1;
        if at < t.first.as_str() {
            t.first = at.into();
        }
        if at > t.last.as_str() {
            t.last = at.into();
        }
        if !source.is_empty() {
            src.insert(source.into());
        }
    }

    pub fn result(self) -> Scan {
        let mut types: Vec<TypeSummary> = self
            .types
            .into_values()
            .map(|(mut t, s)| {
                t.sources = s.into_iter().collect();
                t
            })
            .collect();
        types.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.key.cmp(&b.key)));
        Scan {
            total: self.total,
            sources: self.sources.into_iter().collect(),
            types,
        }
    }
}

/// One entry before it reaches a tile. `values` are keyed by slot id, in the order of the slots, with
/// all their decimals: `written` rounds them, once in the unit of their field.
#[derive(Debug, Clone, PartialEq)]
pub struct HealthEvent {
    /// Stable text identifying the sample (the id is derived from it).
    pub uid: String,
    pub start: String,
    pub end: Option<String>,
    pub tz: i32,
    pub values: Vec<(&'static str, f64)>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Filter {
    /// Inclusive local days, yyyy-mm-dd.
    pub from: Option<String>,
    pub to: Option<String>,
    /// Sources kept; empty = all.
    pub sources: Vec<String>,
}

#[derive(Debug, Default)]
pub struct Collected {
    pub entries: Vec<HealthEvent>,
    /// Samples left out (double recorded sleep, incomplete blood pressure…).
    pub ignored: u64,
}

const GAP_MS: i64 = 90 * 60_000;

fn num(s: Option<&str>) -> Option<f64> {
    s.filter(|s| !s.is_empty())?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}
/// A value as it is written in a field whose unit is worth `k`. In its own unit it stays as imports
/// always wrote it: the print of an event must not change from one import to the next.
pub fn written(slot: &str, value: f64, k: f64) -> f64 {
    match slot {
        "energy" if k == 1.0 => value.round(),
        "systolic" | "diastolic" if k == 1.0 => value,
        _ => (value * k * 100.0).round() / 100.0,
    }
}
fn ms(t: &str) -> i64 {
    DateTime::parse_from_rfc3339(t).map_or(0, |d| d.timestamp_millis())
}
fn iso_ms(t: i64) -> String {
    DateTime::from_timestamp_millis(t)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[derive(Default)]
struct Day {
    sum: f64,
    n: u64,
    tz: i32,
}

/// Keeps what the selected types need, and nothing else: a day's steps are added up as they come.
pub struct Collector {
    keys: HashMap<String, Aggregation>,
    filter: Filter,
    records: HashMap<String, Vec<Record>>,
    workouts: HashMap<String, Vec<Workout>>,
    /// key → day → source → what was counted.
    days: HashMap<String, BTreeMap<String, BTreeMap<String, Day>>>,
    each: HashMap<String, Vec<HealthEvent>>,
    /// key → the unit its samples are in, once normalized.
    units: HashMap<String, String>,
}

impl Collector {
    pub fn new(keys: HashMap<String, Aggregation>, filter: Filter) -> Self {
        Self {
            keys,
            filter,
            records: HashMap::new(),
            workouts: HashMap::new(),
            days: HashMap::new(),
            each: HashMap::new(),
            units: HashMap::new(),
        }
    }

    fn kept(&self, day: &str, source: &str) -> bool {
        let f = &self.filter;
        if f.from.as_deref().is_some_and(|from| day < from)
            || f.to.as_deref().is_some_and(|to| day > to)
        {
            return false;
        }
        f.sources.is_empty() || f.sources.iter().any(|s| s == source)
    }

    pub fn add(&mut self, item: Item) {
        match item {
            Item::Record(r) => self.record(r),
            Item::Workout(w) => {
                let key = workout_key(&w.activity);
                if self.keys.contains_key(&key) && self.kept(&w.day, &w.source) {
                    self.workouts.entry(key).or_default().push(w);
                }
            }
        }
    }

    fn record(&mut self, r: Record) {
        let Some((key, kind)) = key_of_record(&r.r#type) else {
            return;
        };
        let Some(&agg) = self.keys.get(&key) else {
            return;
        };
        if !self.kept(&r.day, &r.source) {
            return;
        }
        match kind {
            Kind::Quantity => {
                let Some(v) = num(r.value.as_deref()) else {
                    return;
                };
                let n = normalize(v, &r.unit);
                if !self.units.contains_key(&key) {
                    let unit = normalized_unit(&r.unit).to_string();
                    self.units.insert(key.clone(), unit);
                }
                if agg == Aggregation::Each {
                    self.each.entry(key).or_default().push(HealthEvent {
                        uid: format!("q|{}|{}|{}|{}", r.r#type, r.start, r.end, r.source),
                        start: r.start,
                        end: None,
                        tz: r.tz,
                        values: vec![("value", n)],
                        note: None,
                    });
                } else {
                    let d = self
                        .days
                        .entry(key)
                        .or_default()
                        .entry(r.day)
                        .or_default()
                        .entry(r.source)
                        .or_insert_with(|| Day {
                            tz: r.tz,
                            ..Day::default()
                        });
                    d.sum += n;
                    d.n += 1;
                }
            }
            Kind::Category => {
                self.each.entry(key).or_default().push(HealthEvent {
                    uid: format!("cat|{}|{}|{}|{}", r.r#type, r.start, r.end, r.source),
                    end: (r.end != r.start).then(|| r.end.clone()),
                    note: category_label(r.value.as_deref()),
                    start: r.start,
                    tz: r.tz,
                    values: vec![],
                });
            }
            _ => self.records.entry(key).or_default().push(r),
        }
    }

    /// The unit of the values of a slot (empty: none).
    pub fn unit_of(&self, key: &str, slot: &str) -> &str {
        match slot {
            "distance" => "km",
            "duration" => "min",
            "energy" => "kcal",
            "systolic" | "diastolic" => "mm[Hg]",
            _ => self.units.get(key).map_or("", String::as_str),
        }
    }

    pub fn entries(&mut self, key: &str) -> Collected {
        match kind_of_key(key) {
            Kind::Workout => self.workout_entries(key),
            Kind::Sleep => sleep_nights(&self.records.remove(key).unwrap_or_default()),
            Kind::Bp => pressure(&self.records.remove(key).unwrap_or_default()),
            Kind::Category => Collected {
                entries: self.each.remove(key).unwrap_or_default(),
                ignored: 0,
            },
            Kind::Quantity => match self.keys.get(key) {
                Some(Aggregation::Each) | None => Collected {
                    entries: self.each.remove(key).unwrap_or_default(),
                    ignored: 0,
                },
                Some(&agg) => self.per_day(key, agg),
            },
        }
    }

    fn workout_entries(&mut self, key: &str) -> Collected {
        let entries = self
            .workouts
            .remove(key)
            .unwrap_or_default()
            .into_iter()
            .map(|w| {
                let mut values = Vec::new();
                if let Some(d) = w.distance_km {
                    values.push(("distance", d));
                }
                if let Some(d) = w.duration_min {
                    values.push(("duration", d));
                }
                if let Some(e) = w.energy_kcal {
                    values.push(("energy", e));
                }
                HealthEvent {
                    uid: format!("workout|{}|{}|{}|{}", w.activity, w.start, w.end, w.source),
                    start: w.start,
                    end: Some(w.end),
                    tz: w.tz,
                    values,
                    note: None,
                }
            })
            .collect();
        Collected {
            entries,
            ignored: 0,
        }
    }

    /// One entry a day. Two devices count the same steps: for a sum only the source that saw the
    /// most that day is kept; an average takes every sample.
    fn per_day(&mut self, key: &str, agg: Aggregation) -> Collected {
        let mut out = Collected::default();
        for (day, by_source) in self.days.remove(key).unwrap_or_default() {
            let all: Vec<&Day> = by_source.values().collect();
            let total_n: u64 = all.iter().map(|d| d.n).sum();
            let value = if agg == Aggregation::DaySum {
                let best = all
                    .iter()
                    .fold(all[0], |a, b| if b.sum > a.sum { b } else { a });
                out.ignored += total_n - best.n;
                best.sum
            } else {
                all.iter().map(|d| d.sum).sum::<f64>() / total_n as f64
            };
            let tz = all[0].tz;
            out.entries.push(HealthEvent {
                uid: format!("day|{key}|{day}"),
                start: noon(&day, tz),
                end: None,
                tz,
                values: vec![("value", value)],
                note: None,
            });
        }
        out
    }
}

/// Noon of a local day, as an instant.
fn noon(day: &str, tz: i32) -> String {
    let t = DateTime::parse_from_rfc3339(&format!("{day}T12:00:00Z"))
        .map_or(0, |d| d.timestamp_millis());
    iso_ms(t - i64::from(tz) * 60_000)
}

/// Systolic and diastolic are two samples taken together: one entry with both.
fn pressure(records: &[Record]) -> Collected {
    struct P {
        start: String,
        tz: i32,
        source: String,
        sys: Option<f64>,
        dia: Option<f64>,
    }
    let mut by: BTreeMap<String, P> = BTreeMap::new();
    let mut order = Vec::new();
    for r in records {
        let Some(v) = num(r.value.as_deref()) else {
            continue;
        };
        let id = format!("{}|{}", r.start, r.source);
        if !by.contains_key(&id) {
            order.push(id.clone());
        }
        let e = by.entry(id).or_insert_with(|| P {
            start: r.start.clone(),
            tz: r.tz,
            source: r.source.clone(),
            sys: None,
            dia: None,
        });
        if r.r#type.ends_with("Systolic") {
            e.sys = Some(v);
        } else {
            e.dia = Some(v);
        }
    }
    let mut out = Collected::default();
    for id in order {
        let e = &by[&id];
        match (e.sys, e.dia) {
            (Some(s), Some(d)) => out.entries.push(HealthEvent {
                uid: format!("bp|{}|{}", e.start, e.source),
                start: e.start.clone(),
                end: None,
                tz: e.tz,
                values: vec![("systolic", s), ("diastolic", d)],
                note: None,
            }),
            _ => out.ignored += 1,
        }
    }
    out
}

/// Sleep phases become one period per night: asleep phases (or "in bed" for old exports) closer
/// than 90 minutes are joined. A night seen by several devices is kept once, from the Watch if
/// there is one, else from the source that recorded the most.
pub fn sleep_nights(records: &[Record]) -> Collected {
    struct Night {
        start: i64,
        end: i64,
        tz: i32,
        source: String,
        asleep_ms: i64,
    }
    let mut by_source: BTreeMap<&str, Vec<&Record>> = BTreeMap::new();
    for r in records {
        by_source.entry(r.source.as_str()).or_default().push(r);
    }
    let mut nights: Vec<Night> = Vec::new();
    for (source, list) in by_source {
        let asleep: Vec<&&Record> = list
            .iter()
            .filter(|r| is_asleep(r.value.as_deref()))
            .collect();
        let used: Vec<&&Record> = if asleep.is_empty() {
            list.iter()
                .filter(|r| is_in_bed(r.value.as_deref()))
                .collect()
        } else {
            asleep
        };
        let mut segs: Vec<(i64, i64, i32)> = used
            .iter()
            .map(|r| (ms(&r.start), ms(&r.end), r.tz))
            .collect();
        segs.sort();
        let mut cur: Option<Night> = None;
        for (s, e, tz) in segs {
            match cur.as_mut() {
                Some(c) if s - c.end <= GAP_MS => {
                    c.end = c.end.max(e);
                    c.asleep_ms += e - s;
                }
                _ => {
                    if let Some(c) = cur.take() {
                        nights.push(c);
                    }
                    cur = Some(Night {
                        start: s,
                        end: e,
                        tz,
                        source: source.into(),
                        asleep_ms: e - s,
                    });
                }
            }
        }
        if let Some(c) = cur {
            nights.push(c);
        }
    }
    let rank = |n: &Night| {
        (if n.source.to_lowercase().contains("watch") {
            1_000_000_000_000_000i64
        } else {
            0
        }) + n.asleep_ms
    };
    nights.sort_by_key(|n| std::cmp::Reverse(rank(n)));
    let mut kept: Vec<Night> = Vec::new();
    let mut out = Collected::default();
    for n in nights {
        if kept.iter().any(|k| n.start < k.end && n.end > k.start) {
            out.ignored += 1;
        } else {
            kept.push(n);
        }
    }
    kept.sort_by_key(|n| n.start);
    out.entries = kept
        .into_iter()
        .map(|n| HealthEvent {
            uid: format!("sleep|{}|{}|{}", iso_ms(n.start), iso_ms(n.end), n.source),
            start: iso_ms(n.start),
            end: Some(iso_ms(n.end)),
            tz: n.tz,
            values: vec![],
            note: None,
        })
        .collect();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The values as a field in their own unit gets them.
    fn rounded(e: &HealthEvent) -> Vec<(&'static str, f64)> {
        let value = |(slot, v): &(&'static str, f64)| (*slot, written(slot, *v, 1.0));
        e.values.iter().map(value).collect()
    }

    #[test]
    fn a_value_is_rounded_in_the_unit_it_is_written_in() {
        assert_eq!(written("value", 0.0123, 1.0), 0.01);
        assert_eq!(written("value", 0.0123, 1000.0), 12.3);
        assert_eq!(written("energy", 300.4, 1.0), 300.0);
        assert_eq!(written("systolic", 121.456, 1.0), 121.456);
    }

    fn rec(
        t: &str,
        start: &str,
        end: &str,
        source: &str,
        unit: &str,
        value: &str,
        day: &str,
    ) -> Record {
        Record {
            r#type: t.into(),
            source: source.into(),
            unit: unit.into(),
            start: start.into(),
            end: end.into(),
            tz: 60,
            value: Some(value.into()),
            day: day.into(),
        }
    }
    fn keys(k: &[(&str, Aggregation)]) -> HashMap<String, Aggregation> {
        k.iter().map(|(k, a)| ((*k).into(), *a)).collect()
    }
    const STEPS: &str = "HKQuantityTypeIdentifierStepCount";

    #[test]
    fn counts_the_types_most_frequent_first() {
        let mut s = Scanner::default();
        for i in 0..3 {
            s.add(&Item::Record(rec(
                STEPS,
                &format!("2026-12-0{}T10:00:00.000Z", i + 1),
                "x",
                "Phone",
                "count",
                "1",
                "d",
            )));
        }
        s.add(&Item::Record(rec(
            "HKQuantityTypeIdentifierBodyMass",
            "2026-12-01T08:00:00.000Z",
            "x",
            "Scale",
            "kg",
            "80",
            "d",
        )));
        s.add(&Item::Record(rec(
            "HKDataTypeIdentifierX",
            "2026-12-01T08:00:00.000Z",
            "x",
            "Scale",
            "kg",
            "80",
            "d",
        )));
        let r = s.result();
        assert_eq!(r.total, 4);
        assert_eq!(r.sources, ["Phone", "Scale"]);
        assert_eq!(
            (
                r.types[0].key.as_str(),
                r.types[0].count,
                r.types[0].first.as_str(),
                r.types[0].last.as_str()
            ),
            (
                STEPS,
                3,
                "2026-12-01T10:00:00.000Z",
                "2026-12-03T10:00:00.000Z"
            )
        );
    }

    #[test]
    fn adds_a_day_of_steps_keeping_the_source_that_saw_most() {
        let mut c = Collector::new(keys(&[(STEPS, Aggregation::DaySum)]), Filter::default());
        for (src, v) in [("Phone", "100"), ("Phone", "50"), ("Watch", "120")] {
            c.add(Item::Record(rec(
                STEPS,
                "2026-12-03T10:00:00.000Z",
                "2026-12-03T10:05:00.000Z",
                src,
                "count",
                v,
                "2026-12-03",
            )));
        }
        let out = c.entries(STEPS);
        assert_eq!(out.entries.len(), 1);
        assert_eq!(rounded(&out.entries[0]), [("value", 150.0)]);
        assert_eq!(out.entries[0].start, "2026-12-03T11:00:00.000Z"); // noon at +01:00
        assert_eq!(out.ignored, 1);
    }

    #[test]
    fn averages_a_day_of_heart_rate_and_filters_days_and_sources() {
        let hr = "HKQuantityTypeIdentifierHeartRate";
        let f = Filter {
            from: Some("2026-12-02".into()),
            to: Some("2026-12-03".into()),
            sources: vec!["Watch".into()],
        };
        let mut c = Collector::new(keys(&[(hr, Aggregation::DayAvg)]), f);
        for (day, src, v) in [
            ("2026-12-01", "Watch", "50"),
            ("2026-12-02", "Watch", "60"),
            ("2026-12-02", "Watch", "80"),
            ("2026-12-02", "Phone", "999"),
            ("2026-12-04", "Watch", "1"),
        ] {
            c.add(Item::Record(rec(
                hr,
                "2026-12-02T10:00:00.000Z",
                "x",
                src,
                "count/min",
                v,
                day,
            )));
        }
        let out = c.entries(hr);
        assert_eq!(out.entries.len(), 1);
        assert_eq!(rounded(&out.entries[0]), [("value", 70.0)]);
    }

    #[test]
    fn makes_one_entry_per_sample_converted_to_the_slot_unit() {
        let bm = "HKQuantityTypeIdentifierBodyMass";
        let mut c = Collector::new(keys(&[(bm, Aggregation::Each)]), Filter::default());
        c.add(Item::Record(rec(
            bm,
            "2026-12-03T07:00:00.000Z",
            "2026-12-03T07:00:00.000Z",
            "Scale",
            "lb",
            "150",
            "2026-12-03",
        )));
        c.add(Item::Record(rec(
            bm,
            "2026-12-04T07:00:00.000Z",
            "x",
            "Scale",
            "kg",
            "bad",
            "2026-12-04",
        )));
        let out = c.entries(bm);
        assert_eq!(out.entries.len(), 1);
        assert_eq!(rounded(&out.entries[0]), [("value", 68.04)]);
        assert_eq!(out.entries[0].uid, "q|HKQuantityTypeIdentifierBodyMass|2026-12-03T07:00:00.000Z|2026-12-03T07:00:00.000Z|Scale");
    }

    #[test]
    fn pairs_blood_pressure_samples_and_drops_the_incomplete() {
        let mut c = Collector::new(keys(&[("bp", Aggregation::Each)]), Filter::default());
        for (t, at, v) in [
            (BP_SYSTOLIC, "2026-12-03T07:00:00.000Z", "120"),
            (BP_DIASTOLIC, "2026-12-03T07:00:00.000Z", "80"),
            (BP_SYSTOLIC, "2026-12-04T07:00:00.000Z", "130"),
        ] {
            c.add(Item::Record(rec(t, at, at, "Cuff", "mmHg", v, "d")));
        }
        let out = c.entries("bp");
        assert_eq!((out.entries.len(), out.ignored), (1, 1));
        assert_eq!(rounded(&out.entries[0]),
            [("systolic", 120.0), ("diastolic", 80.0)]
        );
    }

    #[test]
    fn joins_sleep_phases_into_a_night_and_prefers_the_watch() {
        let asleep = "HKCategoryValueSleepAnalysisAsleepCore";
        let mut c = Collector::new(keys(&[("sleep", Aggregation::Each)]), Filter::default());
        for (src, s, e) in [
            (
                "Watch",
                "2026-12-03T22:00:00.000Z",
                "2026-12-04T01:00:00.000Z",
            ),
            (
                "Watch",
                "2026-12-04T01:30:00.000Z",
                "2026-12-04T06:00:00.000Z",
            ),
            (
                "Phone",
                "2026-12-03T22:30:00.000Z",
                "2026-12-04T05:00:00.000Z",
            ),
            (
                "Watch",
                "2026-12-04T22:00:00.000Z",
                "2026-12-05T06:00:00.000Z",
            ),
        ] {
            c.add(Item::Record(rec(SLEEP, s, e, src, "", asleep, "d")));
        }
        let out = c.entries("sleep");
        assert_eq!(out.entries.len(), 2);
        assert_eq!(out.ignored, 1);
        assert_eq!(
            (out.entries[0].start.as_str(), out.entries[0].end.as_deref()),
            ("2026-12-03T22:00:00.000Z", Some("2026-12-04T06:00:00.000Z"))
        );
        assert!(out.entries[0].uid.ends_with("|Watch"));
    }

    #[test]
    fn makes_workouts_and_categories() {
        let w = Workout {
            activity: "HKWorkoutActivityTypeRunning".into(),
            source: "Watch".into(),
            start: "2026-12-03T17:00:00.000Z".into(),
            end: "2026-12-03T17:30:00.000Z".into(),
            tz: 60,
            day: "d".into(),
            duration_min: Some(30.004),
            distance_km: Some(5.0),
            energy_kcal: Some(300.4),
        };
        let key = workout_key(&w.activity);
        let mind = "HKCategoryTypeIdentifierMindfulSession";
        let mut c = Collector::new(
            keys(&[(key.as_str(), Aggregation::Each), (mind, Aggregation::Each)]),
            Filter::default(),
        );
        c.add(Item::Workout(w));
        c.add(Item::Record(rec(
            mind,
            "2026-12-03T08:00:00.000Z",
            "2026-12-03T08:10:00.000Z",
            "App",
            "",
            "HKCategoryValueNotApplicable",
            "d",
        )));
        let out = c.entries(&key);
        assert_eq!(rounded(&out.entries[0]),
            [("distance", 5.0), ("duration", 30.0), ("energy", 300.0)]
        );
        assert_eq!(
            out.entries[0].end.as_deref(),
            Some("2026-12-03T17:30:00.000Z")
        );
        let cat = c.entries(mind);
        assert_eq!(
            (
                cat.entries[0].note.as_deref(),
                cat.entries[0].end.as_deref()
            ),
            (Some("Not applicable"), Some("2026-12-03T08:10:00.000Z"))
        );
    }
}
