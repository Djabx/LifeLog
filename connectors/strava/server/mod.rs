//! Import of a Strava data export (`export_*.zip`): `activities.csv` and, for each activity, a trace
//! file under `activities/` (GPX, TCX or FIT, the FIT ones sometimes gzip-compressed).
//!
//! The person sends the zip, sees which kinds of activity it holds and chooses a tracker for each,
//! then the server walks the activities one by one: each becomes an entry (distance, duration and
//! elevation gain read from its trace, the Strava name as note) with the trace attached. An
//! entry's id comes from the tracker and the Strava activity id, with the recipe the app uses for
//! its own trace imports, so importing again (or an updated export) adds only what is new, and
//! an entry in the trash or erased for good is not brought back.
//!
//! Only the CSV's first columns are read, by position (the file is in the language of the Strava
//! account): id, date, name, type, description, and the "file name" column (the 13th).

pub mod routes;

use crate::db::{now, ChangeSet, Row};
use crate::traces::{self, Stats, Trace};
use crate::{iso, name_uuid, AppState};
use anyhow::{anyhow, bail, Context, Result};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, Offset, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Activities written to the database per call.
const BATCH: usize = 10;
/// More files than this in a zip is not a Strava export.
const MAX_ENTRIES: usize = 20_000;
/// Unreadable activities named in the summary (the others are only counted).
const NAMED: usize = 20;
/// Column of the file name in `activities.csv`.
const FILE_COLUMN: usize = 12;

/// One row of `activities.csv`.
#[derive(Debug, Clone, PartialEq)]
pub struct Activity {
    pub id: String,
    pub date: String,
    pub name: String,
    pub kind: String,
    pub file: Option<String>,
}

/// Reads `activities.csv`, whatever the language of the account.
pub fn read_csv(bytes: &[u8]) -> Result<Vec<Activity>> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let mut rd = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(bytes);
    let mut out = Vec::new();
    for rec in rd.records() {
        let rec = rec.context("activities.csv")?;
        let get = |i: usize| rec.get(i).map(str::trim).unwrap_or_default();
        let id = get(0);
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let file = get(FILE_COLUMN);
        out.push(Activity {
            id: id.to_string(),
            date: get(1).to_string(),
            name: get(2).to_string(),
            kind: get(3).to_string(),
            file: (!file.is_empty()).then(|| file.to_string()),
        });
    }
    Ok(out)
}

const MONTHS: [(&str, u32); 36] = [
    ("janv", 1),
    ("févr", 2),
    ("fevr", 2),
    ("mars", 3),
    ("avr", 4),
    ("mai", 5),
    ("juin", 6),
    ("juil", 7),
    ("août", 8),
    ("aout", 8),
    ("sept", 9),
    ("oct", 10),
    ("nov", 11),
    ("déc", 12),
    ("dec", 12),
    ("jan", 1),
    ("feb", 2),
    ("mar", 3),
    ("apr", 4),
    ("may", 5),
    ("jun", 6),
    ("jul", 7),
    ("aug", 8),
    ("sep", 9),
    ("octo", 10),
    ("nove", 11),
    ("dece", 12),
    ("juill", 7),
    ("sepa", 9),
    ("janu", 1),
    ("febr", 2),
    ("marc", 3),
    ("apri", 4),
    ("june", 6),
    ("july", 7),
    ("augu", 8),
];

/// The date of an activity as the CSV writes it ("19 oct. 2026, 16:16:46" or "Oct 19, 2026, 4:16:46 PM"),
/// in UTC. Only used when the trace itself has no time.
pub fn parse_date(text: &str) -> Option<i64> {
    let t = text.trim().to_lowercase().replace([',', '.'], " ");
    let words: Vec<&str> = t.split_whitespace().collect();
    let month = |w: &str| {
        MONTHS
            .iter()
            .find(|(m, _)| w.starts_with(m))
            .map(|(_, n)| *n)
    };
    let (mut day, mut mon, mut year) = (None, None, None);
    let mut clock = None;
    let mut pm = None;
    for w in &words {
        if w.contains(':') {
            clock = NaiveTime::parse_from_str(w, "%H:%M:%S")
                .or_else(|_| NaiveTime::parse_from_str(w, "%H:%M"))
                .ok();
        } else if *w == "pm" || *w == "am" {
            pm = Some(*w == "pm");
        } else if let Ok(n) = w.parse::<u32>() {
            if n > 31 {
                year = Some(n as i32);
            } else if day.is_none() {
                day = Some(n);
            }
        } else if mon.is_none() {
            mon = month(w);
        }
    }
    let mut time = clock.unwrap_or_default();
    if let (Some(pm), true) = (pm, clock.is_some()) {
        use chrono::Timelike;
        let h = time.hour() % 12 + if pm { 12 } else { 0 };
        time = time.with_hour(h)?;
    }
    let date = NaiveDate::from_ymd_opt(year?, mon?, day?)?;
    Some(
        Utc.from_utc_datetime(&NaiveDateTime::new(date, time))
            .timestamp_millis(),
    )
}

/// What the zip holds, for the preview.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Summary {
    pub activities: usize,
    /// Activities that come with a trace file.
    pub with_file: usize,
    pub types: Vec<TypeCount>,
    pub first: Option<String>,
    pub last: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TypeCount {
    #[serde(rename = "type")]
    pub kind: String,
    pub count: usize,
    pub with_file: usize,
}

pub fn summarize(acts: &[Activity]) -> Summary {
    let mut by: Vec<TypeCount> = Vec::new();
    for a in acts {
        let i = match by.iter().position(|t| t.kind == a.kind) {
            Some(i) => i,
            None => {
                by.push(TypeCount {
                    kind: a.kind.clone(),
                    count: 0,
                    with_file: 0,
                });
                by.len() - 1
            }
        };
        by[i].count += 1;
        by[i].with_file += usize::from(a.file.is_some());
    }
    by.sort_by(|a, b| b.count.cmp(&a.count).then(a.kind.cmp(&b.kind)));
    let dates: Vec<i64> = acts.iter().filter_map(|a| parse_date(&a.date)).collect();
    let iso_of = |ms: i64| chrono::DateTime::from_timestamp_millis(ms).map(iso);
    Summary {
        activities: acts.len(),
        with_file: acts.iter().filter(|a| a.file.is_some()).count(),
        types: by,
        first: dates.iter().min().and_then(|m| iso_of(*m)),
        last: dates.iter().max().and_then(|m| iso_of(*m)),
    }
}

/// Reads one entry of the zip (the file is opened again each time: nothing stays in memory).
fn read_entry(path: &Path, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let f = zip.by_name(name).with_context(|| name.to_string())?;
    let mut out = Vec::new();
    f.take(limit + 1).read_to_end(&mut out)?;
    if out.len() as u64 > limit {
        bail!("{name}: too big");
    }
    Ok(out)
}

/// Opens an uploaded zip: it must hold `activities.csv`.
pub fn open_export(path: &Path) -> Result<Vec<Activity>> {
    let n = zip::ZipArchive::new(std::fs::File::open(path)?)
        .map_err(|_| anyhow!("not a Strava export"))?
        .len();
    if n > MAX_ENTRIES {
        bail!("not a Strava export: too many files");
    }
    let csv = read_entry(path, "activities.csv", 64 * 1024 * 1024)
        .map_err(|_| anyhow!("not a Strava export"))?;
    read_csv(&csv)
}

// ---------- the import itself ----------

/// How one value of a trace goes into a tracker's field.
#[derive(Debug, Clone, Deserialize)]
pub struct Target {
    pub id: String,
    /// What the value is multiplied by to be in the field's unit.
    #[serde(default = "one")]
    pub factor: f64,
}
fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct Fields {
    pub distance: Option<Target>,
    pub duration: Option<Target>,
    pub ascent: Option<Target>,
}

/// A tracker to create for a type of activity.
#[derive(Debug, Clone, Deserialize)]
pub struct NewTracker {
    pub name: String,
    pub icon: Option<String>,
    pub group: Option<String>,
    /// Names of the three fields: distance (km), duration (min), elevation gain (m).
    pub fields: [String; 3],
}

/// Where the activities of one type go.
#[derive(Debug, Clone, Deserialize)]
pub struct Mapping {
    /// An existing tracker (with the fields that take each value), or…
    pub tracker_id: Option<String>,
    #[serde(default)]
    pub fields: Fields,
    /// …a new one.
    pub create: Option<NewTracker>,
    /// The tracker keeps periods (the entry gets an end).
    #[serde(default)]
    pub span: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RunRequest {
    /// By type of activity.
    pub mapping: HashMap<String, Mapping>,
    #[serde(default = "yes")]
    pub keep_files: bool,
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct Progress {
    pub state: String,
    pub done: usize,
    pub total: usize,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// In the trash or erased for good: not brought back.
    pub skipped: usize,
    /// No trace file in the export (manual activities).
    pub no_file: usize,
    pub unreadable: usize,
    /// The first unreadable ones, by name.
    pub unreadable_names: Vec<String>,
    pub files_kept: usize,
    /// Not kept: the space for attached files ran out.
    pub files_dropped: usize,
    pub trackers_created: usize,
    pub error: Option<String>,
}

pub struct Job {
    pub user_id: String,
    pub path: PathBuf,
    pub activities: Vec<Activity>,
    pub progress: Progress,
}

impl crate::imports::ImportJob for Job {
    type Progress = Progress;
    fn user_id(&self) -> &str {
        &self.user_id
    }
    fn path(&self) -> &std::path::Path {
        &self.path
    }
    fn state(&self) -> &str {
        &self.progress.state
    }
    fn begin(&mut self) {
        self.progress.state = "running".into();
    }
    fn progress(&self) -> Progress {
        self.progress.clone()
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    crate::lock(m)
}

/// Id of the entry made from a Strava activity: the app's recipe for traces (`traceEventId`).
pub fn event_id(tracker_id: &str, activity_id: &str) -> String {
    name_uuid(&format!(
        "lifelog-trace\n{tracker_id}\nstrava:{activity_id}"
    ))
}

fn attachment_id(event_id: &str, sha: &str) -> String {
    name_uuid(&format!("lifelog-attachment\n{event_id}\n{sha}"))
}

fn mime_of(f: traces::Format) -> &'static str {
    match f {
        traces::Format::Gpx => "application/gpx+xml",
        traces::Format::Tcx => "application/vnd.garmin.tcx+xml",
        traces::Format::Fit => "application/vnd.ant.fit",
    }
}

fn sha_hex(b: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(b)
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}

fn round(v: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (v * k).round() / k
}

fn tracker_rows(state: &AppState, n: &NewTracker, order: f64) -> (Row, [Row; 3], [String; 3]) {
    let now_s = iso(Utc::now());
    let tid = uuid::Uuid::now_v7().to_string();
    let mut t = Row::new();
    for (k, v) in [
        ("id", json!(tid)),
        ("name", json!(n.name)),
        ("icon", json!(n.icon)),
        ("color", Value::Null),
        ("polarity", json!("neutral")),
        ("display_mode", json!("frequency")),
        ("goal_kind", Value::Null),
        ("goal_count", Value::Null),
        ("goal_period", Value::Null),
        ("sort_order", json!(order)),
        ("archived_at", Value::Null),
        ("achievements", Value::Null),
        ("tile", Value::Null),
        ("show_next", Value::Null),
        ("span", Value::Null),
        ("display", Value::Null),
        ("manual", json!(0)),
        ("grp", json!(n.group)),
        (
            "tags",
            json!(n.group.as_ref().map(|g| json!([g]).to_string())),
        ),
        ("pinned", Value::Null),
        ("hide_log", Value::Null),
        ("created_at", json!(now_s)),
        ("updated_at", json!(state.hlc.now())),
        ("deleted_at", Value::Null),
        ("device_id", json!(crate::hlc::SERVER_DEVICE)),
    ] {
        t.insert(k.into(), v);
    }
    let units = ["km", "min", "m"];
    let ids = [
        uuid::Uuid::now_v7().to_string(),
        uuid::Uuid::now_v7().to_string(),
        uuid::Uuid::now_v7().to_string(),
    ];
    let field = |i: usize| {
        let mut f = Row::new();
        for (k, v) in [
            ("id", json!(ids[i])),
            ("tracker_id", json!(tid)),
            ("name", json!(n.fields[i])),
            ("unit", json!(units[i])),
            ("sort_order", json!(i as f64)),
            ("created_at", json!(now_s)),
            ("updated_at", json!(state.hlc.now())),
            ("deleted_at", Value::Null),
            ("device_id", json!(crate::hlc::SERVER_DEVICE)),
        ] {
            f.insert(k.into(), v);
        }
        f
    };
    (t, [field(0), field(1), field(2)], ids)
}

/// What one activity gives: the entry, and the trace to attach.
struct Made {
    row: Row,
    hash: String,
}

fn entry(
    state: &AppState,
    tracker: &str,
    m: &Mapping,
    fields: &Fields,
    a: &Activity,
    trace: &Trace,
    s: &Stats,
) -> Option<Made> {
    let start = s.start.or_else(|| parse_date(&a.date))?;
    let started = chrono::DateTime::from_timestamp_millis(start)?;
    let offset = state
        .config
        .timezone
        .offset_from_utc_datetime(&started.naive_utc())
        .fix()
        .local_minus_utc()
        / 60;
    let mut measures = serde_json::Map::new();
    let mut put = |t: &Option<Target>, v: Option<f64>| {
        if let (Some(t), Some(v)) = (t, v) {
            measures.insert(t.id.clone(), json!(round(v * t.factor, 2)));
        }
    };
    put(&fields.distance, Some(round(s.distance_m / 1000.0, 2)));
    put(
        &fields.duration,
        s.duration_ms.map(|d| round(d as f64 / 60_000.0, 1)),
    );
    put(&fields.ascent, s.min_ele.map(|_| s.ascent_m.round()));
    let measures = (!measures.is_empty()).then(|| Value::Object(measures).to_string());
    let end = if m.span {
        s.duration_ms
            .map(|d| iso(started + chrono::TimeDelta::milliseconds(d)))
    } else {
        None
    };
    let hash = format!(
        "{}|{}",
        end.clone().unwrap_or_default(),
        measures.clone().unwrap_or_default()
    );
    let id = event_id(tracker, &a.id);
    let note = (!a.name.is_empty()).then(|| a.name.clone());
    let source = json!({ "trace": trace.format.as_str(), "uid": format!("strava:{}", a.id), "from": "strava", "h": hash }).to_string();
    let mut row = Row::new();
    for (k, v) in [
        ("id", json!(id)),
        ("tracker_id", json!(tracker)),
        ("occurred_at", json!(iso(started))),
        ("tz_offset", json!(offset)),
        ("measures", json!(measures)),
        ("note", json!(note)),
        ("ended_at", json!(end)),
        ("source", json!(source)),
        ("created_at", json!(iso(Utc::now()))),
        ("updated_at", json!(state.hlc.now())),
        ("deleted_at", Value::Null),
        ("device_id", json!(crate::hlc::SERVER_DEVICE)),
    ] {
        row.insert(k.into(), v);
    }
    Some(Made { row, hash })
}

fn set(job: &Arc<Mutex<Job>>, f: impl FnOnce(&mut Progress)) {
    f(&mut lock(job).progress);
}

/// Runs an import to its end; the progress is kept in the job.
pub async fn run(state: AppState, job: Arc<Mutex<Job>>, req: RunRequest) {
    let result = run_inner(&state, &job, req).await;
    // The same outing may already be there from another source (Apple Health…): one entry.
    let result = match result {
        Ok(()) => {
            let uid = lock(&job).user_id.clone();
            // The import is done even if the merge fails: the next import tries again.
            if let Err(e) = crate::dedupe::merge_duplicates(&state, &uid, None).await {
                tracing::warn!("Strava import, merging duplicates: {e:#}");
            }
            Ok(())
        }
        e => e,
    };
    set(&job, |p| match result {
        Ok(()) => p.state = "done".into(),
        Err(e) => {
            tracing::warn!("Strava import: {e:#}");
            p.state = "failed".into();
            p.error = Some(format!("{e:#}"));
        }
    });
    let path = {
        let mut j = lock(&job);
        j.activities = Vec::new();
        j.path.clone()
    };
    let _ = std::fs::remove_file(path);
}

async fn run_inner(state: &AppState, job: &Arc<Mutex<Job>>, req: RunRequest) -> Result<()> {
    let (uid, path, acts) = {
        let j = lock(job);
        (j.user_id.clone(), j.path.clone(), j.activities.clone())
    };
    // Trackers to create, once.
    let mut targets: HashMap<String, (String, Fields, bool)> = HashMap::new();
    let mut setup = ChangeSet::default();
    let existing_trackers = state.db.tracker_count(&uid).await? as f64;
    for (i, (kind, m)) in req.mapping.iter().enumerate() {
        if let Some(n) = &m.create {
            let (t, fs, ids) = tracker_rows(state, n, existing_trackers + i as f64);
            let tid = t["id"].as_str().unwrap_or_default().to_string();
            let target = |i: usize| {
                Some(Target {
                    id: ids[i].clone(),
                    factor: 1.0,
                })
            };
            targets.insert(
                kind.clone(),
                (
                    tid,
                    Fields {
                        distance: target(0),
                        duration: target(1),
                        ascent: target(2),
                    },
                    m.span,
                ),
            );
            setup.tracker.push(t);
            setup.tracker_field.extend(fs);
        } else if let Some(t) = &m.tracker_id {
            if !state.db.tracker_exists(&uid, t).await? {
                bail!("unknown tracker for {kind}");
            }
            targets.insert(kind.clone(), (t.clone(), m.fields.clone(), m.span));
        }
    }
    let created = setup.tracker.len();
    if !setup.is_empty() {
        state.db.apply_with(&uid, &setup, false).await?;
    }
    set(job, |p| {
        p.state = "running".into();
        p.trackers_created = created;
        p.total = acts.len();
    });
    let purged = state.db.purged_event_ids(&uid).await?;
    let mut space = true;
    for chunk in acts.chunks(BATCH) {
        let mut changes = ChangeSet::default();
        // (event id, inflated trace, format) of the entries to attach once written.
        let mut files: Vec<(String, Vec<u8>, traces::Format, String)> = Vec::new();
        let mut made: Vec<(String, Made)> = Vec::new();
        let (mut no_file, mut bad, mut names) = (0usize, 0usize, Vec::new());
        for a in chunk {
            let Some((tracker, fields, span)) = targets.get(&a.kind) else {
                continue; // a type left out of the mapping
            };
            let Some(file) = &a.file else {
                no_file += 1;
                continue;
            };
            let (p, f) = (path.clone(), file.clone());
            let read = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, Trace)> {
                let raw = read_entry(&p, &f, traces::MAX_INFLATED)?;
                traces::read(&raw).map_err(|e| anyhow!("{f}: {e}"))
            })
            .await?;
            let Ok((data, trace)) = read else {
                bad += 1;
                if names.len() < NAMED {
                    names.push(a.id.clone());
                }
                continue;
            };
            let s = traces::stats(&trace.points);
            let m = Mapping {
                tracker_id: Some(tracker.clone()),
                fields: fields.clone(),
                create: None,
                span: *span,
            };
            let Some(e) = entry(state, tracker, &m, fields, a, &trace, &s) else {
                bad += 1;
                if names.len() < NAMED {
                    names.push(a.id.clone());
                }
                continue;
            };
            let ext = trace.format.as_str();
            files.push((
                e.row["id"].as_str().unwrap_or_default().to_string(),
                if req.keep_files { data } else { Vec::new() },
                trace.format,
                format!("{}.{ext}", a.id),
            ));
            made.push((a.id.clone(), e));
        }
        // What is there already, to leave it alone.
        let ids: Vec<String> = made
            .iter()
            .filter_map(|(_, m)| m.row["id"].as_str().map(String::from))
            .collect();
        let there = state.db.event_states(&uid, &ids).await?;
        let (mut added, mut updated, mut unchanged, mut skipped) = (0, 0, 0, 0);
        let mut attach: Vec<usize> = Vec::new();
        for (i, (_, m)) in made.iter().enumerate() {
            let id = m.row["id"].as_str().unwrap_or_default();
            match there.get(id) {
                None if purged.contains(id) => skipped += 1,
                None => {
                    added += 1;
                    changes.event.push(m.row.clone());
                    attach.push(i);
                }
                Some((true, _)) => skipped += 1,
                Some((false, h)) if h.as_deref() == Some(m.hash.as_str()) => unchanged += 1,
                Some((false, _)) => {
                    updated += 1;
                    changes.event.push(m.row.clone());
                    attach.push(i);
                }
            }
        }
        let (mut kept, mut dropped) = (0, 0);
        if req.keep_files {
            for i in attach {
                let (event, data, format, name) = &files[i];
                if !space {
                    dropped += 1;
                    continue;
                }
                let sha = sha_hex(data);
                match crate::blobs::store(state, &uid, &sha, data).await {
                    Ok(_) => {}
                    Err(crate::error::AppError::QuotaFull) => {
                        space = false;
                        dropped += 1;
                        continue;
                    }
                    Err(e) => bail!("{e}"),
                }
                let mut r = Row::new();
                for (k, v) in [
                    ("id", json!(attachment_id(event, &sha))),
                    ("event_id", json!(event)),
                    ("kind", json!("trace")),
                    ("name", json!(name)),
                    ("mime", json!(mime_of(*format))),
                    ("size", json!(data.len())),
                    ("sha256", json!(sha)),
                    ("thumb", Value::Null),
                    ("created_at", json!(now())),
                    ("updated_at", json!(state.hlc.now())),
                    ("device_id", json!(crate::hlc::SERVER_DEVICE)),
                ] {
                    r.insert(k.into(), v);
                }
                changes.attachment.push(r);
                kept += 1;
            }
        }
        if !changes.is_empty() {
            state.db.apply_with(&uid, &changes, false).await?;
        }
        set(job, |p| {
            p.done += chunk.len();
            p.added += added;
            p.updated += updated;
            p.unchanged += unchanged;
            p.skipped += skipped;
            p.no_file += no_file;
            p.unreadable += bad;
            for n in names {
                if p.unreadable_names.len() < NAMED {
                    p.unreadable_names.push(n);
                }
            }
            p.files_kept += kept;
            p.files_dropped += dropped;
        });
    }
    Ok(())
}

impl crate::db::Db {
    /// How many trackers the user has (for the order of the ones an import creates).
    pub async fn tracker_count(&self, user_id: &str) -> Result<i64> {
        use sqlx::Row as _;
        Ok(
            sqlx::query("SELECT CAST(COUNT(*) AS BIGINT) AS n FROM tracker WHERE user_id = $1")
                .bind(user_id)
                .fetch_one(&self.pool)
                .await?
                .get::<i64, _>("n"),
        )
    }

    /// For these entry ids: whether each is in the trash, and the hash its `source` keeps.
    pub async fn event_states(
        &self,
        user_id: &str,
        ids: &[String],
    ) -> Result<HashMap<String, (bool, Option<String>)>> {
        use sqlx::Row as _;
        let mut out = HashMap::new();
        if ids.is_empty() {
            return Ok(out);
        }
        let marks: Vec<String> = (0..ids.len()).map(|i| format!("${}", i + 2)).collect();
        let sql = format!(
            "SELECT id, deleted_at, source FROM event WHERE user_id = $1 AND id IN ({})",
            marks.join(",")
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
        for id in ids {
            q = q.bind(id);
        }
        for r in q.fetch_all(&self.pool).await? {
            let source: Option<String> = r.try_get("source")?;
            let hash = source
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| v["h"].as_str().map(String::from));
            out.insert(
                r.try_get::<String, _>("id")?,
                (
                    r.try_get::<Option<String>, _>("deleted_at")?.is_some(),
                    hash,
                ),
            );
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_csv_by_position_whatever_the_language() {
        let csv = "\u{feff}Activity ID,Activity Date,Activity Name,Activity Type,Description,Elapsed,Distance,a,b,c,d,e,Filename\n\
                   7,\"Oct 19, 2026, 4:16:46 PM\",\"Run, evening\",Run,,1,2,,,,,,activities/7.gpx\n\
                   8,\"19 oct. 2026, 16:16:46\",Manual,Yoga,,1,2,,,,,,\n\
                   not-an-id,x,x,x,x\n";
        let acts = read_csv(csv.as_bytes()).unwrap();
        assert_eq!(acts.len(), 2);
        assert_eq!(
            (
                acts[0].id.as_str(),
                acts[0].name.as_str(),
                acts[0].kind.as_str(),
                acts[0].file.as_deref()
            ),
            ("7", "Run, evening", "Run", Some("activities/7.gpx"))
        );
        assert_eq!(acts[1].file, None);
    }

    #[test]
    fn reads_dates_in_french_and_english() {
        let want = Some(
            Utc.with_ymd_and_hms(2026, 10, 19, 16, 16, 46)
                .unwrap()
                .timestamp_millis(),
        );
        assert_eq!(parse_date("19 oct. 2026, 16:16:46"), want);
        assert_eq!(parse_date("Oct 19, 2026, 4:16:46 PM"), want);
        assert_eq!(
            parse_date("1 déc. 2026, 08:00:00"),
            Some(
                Utc.with_ymd_and_hms(2026, 12, 1, 8, 0, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
        assert_eq!(
            parse_date("12 août 2026, 00:00:00"),
            Some(
                Utc.with_ymd_and_hms(2026, 8, 12, 0, 0, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
        assert_eq!(
            parse_date("Dec 1, 2026, 12:05:00 AM"),
            Some(
                Utc.with_ymd_and_hms(2026, 12, 1, 0, 5, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
        assert_eq!(parse_date("not a date"), None);
        assert_eq!(parse_date(""), None);
    }

    #[test]
    fn counts_the_types_most_frequent_first() {
        let a = |id: &str, kind: &str, file: bool| Activity {
            id: id.into(),
            date: "1 janv. 2026, 10:00:00".into(),
            name: String::new(),
            kind: kind.into(),
            file: file.then(|| "f".into()),
        };
        let s = summarize(&[
            a("1", "Run", true),
            a("2", "Ride", true),
            a("3", "Run", false),
        ]);
        assert_eq!((s.activities, s.with_file), (3, 2));
        assert_eq!(
            s.types[0],
            TypeCount {
                kind: "Run".into(),
                count: 2,
                with_file: 1
            }
        );
        assert!(s.first.is_some());
    }

    #[test]
    fn ids_follow_the_apps_recipe() {
        assert_eq!(event_id("t1", "5"), event_id("t1", "5"));
        assert_ne!(event_id("t1", "5"), event_id("t2", "5"));
        assert_ne!(event_id("t1", "5"), attachment_id("t1", "5"));
    }
}
