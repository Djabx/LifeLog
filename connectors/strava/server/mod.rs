//! Import of a Strava data export (`export_*.zip`): `activities.csv` and, for each activity, a trace
//! file under `activities/` (GPX, TCX or FIT, the FIT ones sometimes gzip-compressed).
//!
//! The person sends the zip, sees which kinds of activity it holds and chooses a tile for each,
//! then the server walks the activities one by one: each becomes an entry (distance, duration and
//! elevation gain read from its trace, the Strava name as note) with the trace attached. An
//! entry's id comes from the tile and the Strava activity id, with the recipe the app uses for
//! its own trace imports, so importing again (or an updated export) adds only what is new,
//! an entry in the trash or erased for good is not brought back, and what the person changed in an
//! entry stays.
//!
//! Only the CSV's first columns are read, by position (the file is in the language of the Strava
//! account): id, date, name, type, description, and the "file name" column (the 13th).

pub mod routes;

/// The file import's routes, mounted by the core under `/api/v1/import/strava` (see `build.rs`).
pub fn import_routes() -> axum::Router<crate::AppState> {
    use axum::routing::{get, post};
    axum::Router::new()
        .route("/", post(routes::upload))
        .route("/{id}", get(routes::status))
        .route("/{id}/run", post(routes::start))
}

use crate::connector::Known;
use crate::db::{ChangeSet, Row};
use crate::traces::{self, Stats, Trace};
use crate::{iso, name_uuid, AppState};
use anyhow::{anyhow, bail, Context, Result};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, Offset, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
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

/// How one value of a trace goes into a tile's field.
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

/// A tile to create for a type of activity.
#[derive(Debug, Clone, Deserialize)]
pub struct NewTile {
    pub name: String,
    pub icon: Option<String>,
    pub group: Option<String>,
    /// Names of the three fields: distance (km), duration (min), elevation gain (m).
    pub fields: [String; 3],
}

/// Where the activities of one type go.
#[derive(Debug, Clone, Deserialize)]
pub struct Mapping {
    /// An existing tile (with the fields that take each value), or…
    pub tile_id: Option<String>,
    #[serde(default)]
    pub fields: Fields,
    /// …a new one.
    pub create: Option<NewTile>,
    /// The tile keeps periods (the entry gets an end).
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
    pub tiles_created: usize,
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
pub fn event_id(tile_id: &str, activity_id: &str) -> String {
    name_uuid(&format!(
        "lifelog-trace\n{tile_id}\nstrava:{activity_id}"
    ))
}

fn round(v: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (v * k).round() / k
}

fn tile_rows(state: &AppState, n: &NewTile, order: f64) -> (Row, [Row; 3], [String; 3]) {
    let now_s = iso(Utc::now());
    let tid = uuid::Uuid::now_v7().to_string();
    let t = crate::db::server_row(
        "tile",
        &now_s,
        state.hlc.now(),
        [
            ("id", json!(tid)),
            ("name", json!(n.name)),
            ("icon", json!(n.icon)),
            ("polarity", json!("neutral")),
            ("display_mode", json!("frequency")),
            ("sort_order", json!(order)),
            ("manual", json!(0)),
            ("grp", json!(n.group)),
            (
                "tags",
                json!(n.group.as_ref().map(|g| json!([g]).to_string())),
            ),
        ],
    );
    let units = ["km", "min", "m"];
    let ids = [
        uuid::Uuid::now_v7().to_string(),
        uuid::Uuid::now_v7().to_string(),
        uuid::Uuid::now_v7().to_string(),
    ];
    let field = |i: usize| {
        crate::db::server_row(
            "tile_field",
            &now_s,
            state.hlc.now(),
            [
                ("id", json!(ids[i])),
                ("tile_id", json!(tid)),
                ("name", json!(n.fields[i])),
                ("unit", json!(units[i])),
                ("sort_order", json!(i as f64)),
            ],
        )
    };
    (t, [field(0), field(1), field(2)], ids)
}

/// What one activity gives: the entry, and the trace to attach.
struct Made {
    row: Row,
    hash: String,
    /// It came with a merged tile, under another id.
    moved: bool,
}

fn entry(
    state: &AppState,
    tile: &str,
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
    let id = event_id(tile, &a.id);
    let note = (!a.name.is_empty()).then(|| a.name.clone());
    let source = json!({ "trace": trace.format.as_str(), "uid": format!("strava:{}", a.id), "from": "strava", "h": hash }).to_string();
    let mut row = Row::new();
    for (k, v) in [
        ("id", json!(id)),
        ("tile_id", json!(tile)),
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
    Some(Made {
        row,
        hash,
        moved: false,
    })
}

/// The `h` that the last import left in the source of an event.
fn written_hash(event: &Row) -> Option<String> {
    let source: Value = serde_json::from_str(event["source"].as_str()?).ok()?;
    source["h"].as_str().map(String::from)
}

/// The event of an activity that gives other values than at the last import. `h` holds what that
/// import wrote, so a value or an end that differs from it is the person's own (one they cleared
/// too) and stays, like the note and the date. Only what nobody changed follows the file.
fn corrected(state: &AppState, old: &Row, new: &Row) -> Row {
    let object = |v: Option<&str>| -> Row {
        v.and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default()
    };
    let mut source = object(old["source"].as_str());
    let hash = source.get("h").and_then(Value::as_str).unwrap_or("");
    let (end, written) = match hash.split_once('|') {
        Some((end, written)) => (Some(end), object(Some(written))),
        None => (None, Row::new()),
    };
    let same = |a: Option<&Value>, b: Option<&Value>| {
        let number = |v: Option<&Value>| v.and_then(Value::as_f64);
        number(a) == number(b)
    };
    let mut measures = object(old["measures"].as_str());
    let given = object(new["measures"].as_str());
    let mine: HashSet<String> = measures
        .keys()
        .chain(written.keys())
        .filter(|k| !same(measures.get(*k), written.get(*k)))
        .cloned()
        .collect();
    measures.retain(|k, _| mine.contains(k) || given.contains_key(k) || !written.contains_key(k));
    measures.extend(given.into_iter().filter(|(k, _)| !mine.contains(k)));
    let mut row = old.clone();
    // The end of an event that was moved would be that of another moment.
    if end == Some(old["ended_at"].as_str().unwrap_or(""))
        && old["occurred_at"] == new["occurred_at"]
    {
        row.insert("ended_at".into(), new["ended_at"].clone());
    }
    source.extend(object(new["source"].as_str()));
    let measures = (!measures.is_empty()).then(|| Value::Object(measures).to_string());
    row.insert("measures".into(), json!(measures));
    row.insert("source".into(), json!(Value::Object(source).to_string()));
    // A device's clock can be ahead of ours.
    if let Some(at) = old["updated_at"].as_str() {
        state.hlc.receive(at);
    }
    row.insert("updated_at".into(), json!(state.hlc.now()));
    row.insert("device_id".into(), json!(crate::hlc::SERVER_DEVICE));
    row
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
            p.error = Some(crate::error::describe(&e));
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
    // Tiles to create, once.
    let mut targets: HashMap<String, (String, Fields, bool)> = HashMap::new();
    let mut setup = ChangeSet::default();
    let existing_tiles = state.db.tile_count(&uid).await? as f64;
    for (i, (kind, m)) in req.mapping.iter().enumerate() {
        if let Some(n) = &m.create {
            let (t, fs, ids) = tile_rows(state, n, existing_tiles + i as f64);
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
            setup.tile.push(t);
            setup.tile_field.extend(fs);
        } else if let Some(t) = &m.tile_id {
            if !state.db.tile_exists(&uid, t).await? {
                bail!("unknown tile for {kind}");
            }
            targets.insert(kind.clone(), (t.clone(), m.fields.clone(), m.span));
        }
    }
    let created = setup.tile.len();
    if !setup.is_empty() {
        state.db.apply_with(&uid, &setup, false).await?;
    }
    set(job, |p| {
        p.state = "running".into();
        p.tiles_created = created;
        p.total = acts.len();
    });
    let purged = state.db.purged_event_ids(&uid).await?;
    // What each tile has: an activity that came with a merged tile keeps the id it had there.
    let mut known: HashMap<String, Known> = HashMap::new();
    for (tile, ..) in targets.values() {
        if !known.contains_key(tile) {
            known.insert(tile.clone(), state.db.known_events(&uid, tile).await?);
        }
    }
    let mut space = true;
    for chunk in acts.chunks(BATCH) {
        // Only the tiles of this batch: one already filled may be merged without stopping the rest.
        let tiles: HashSet<&String> = chunk
            .iter()
            .filter_map(|a| targets.get(&a.kind).map(|(tile, ..)| tile))
            .collect();
        crate::imports::tiles_there(state, &uid, tiles).await?;
        let mut changes = ChangeSet::default();
        // (event id, inflated trace, format) of the entries to attach once written.
        let mut files: Vec<(String, Vec<u8>, traces::Format, String)> = Vec::new();
        let mut made: Vec<(String, Made)> = Vec::new();
        let (mut no_file, mut bad, mut names) = (0usize, 0usize, Vec::new());
        for a in chunk {
            let Some((tile, fields, span)) = targets.get(&a.kind) else {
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
                tile_id: Some(tile.clone()),
                fields: fields.clone(),
                create: None,
                span: *span,
            };
            let Some(mut e) = entry(state, tile, &m, fields, a, &trace, &s) else {
                bad += 1;
                if names.len() < NAMED {
                    names.push(a.id.clone());
                }
                continue;
            };
            let id = event_id(tile, &a.id);
            let there = known[tile].id_of("strava", &format!("strava:{}", a.id), id.clone());
            e.moved = there != id;
            let id = there;
            e.row.insert("id".into(), json!(id));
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
        let there = state.db.events_by_ids(&uid, &ids).await?;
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
                Some(old) if !old["deleted_at"].is_null() => skipped += 1,
                // The merge gave its measures other fields, so its hash says nothing: it is left
                // as it is rather than losing what the person changed.
                Some(_) if m.moved => unchanged += 1,
                Some(old) if written_hash(old).as_deref() == Some(m.hash.as_str()) => unchanged += 1,
                Some(old) => {
                    updated += 1;
                    changes.event.push(corrected(state, old, &m.row));
                    // Brought together with another source's event, which holds the file.
                    if old["same_as"].is_null() {
                        attach.push(i);
                    }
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
                let r = match traces::attach(state, &uid, event, name, *format, data).await? {
                    traces::Attached::Row(r) => r,
                    traces::Attached::Full => {
                        space = false;
                        dropped += 1;
                        continue;
                    }
                    traces::Attached::Erased => continue,
                };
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
    /// How many tiles the user has (for the order of the ones an import creates).
    pub async fn tile_count(&self, user_id: &str) -> Result<i64> {
        use sqlx::Row as _;
        Ok(
            sqlx::query("SELECT CAST(COUNT(*) AS BIGINT) AS n FROM tile WHERE user_id = $1")
                .bind(user_id)
                .fetch_one(&self.pool)
                .await?
                .get::<i64, _>("n"),
        )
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
        assert_ne!(event_id("t1", "5"), traces::attachment_id("t1", "5"));
    }
}
