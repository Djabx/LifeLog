//! One import of an Apple Health export: the file is sent and scanned, the person chooses where
//! each type goes, then the import runs in the background and its progress is polled.

use super::catalog::{kind_of_key, slots_of, Aggregation, Kind};
use super::collect::{Collector, Filter, Scan, Scanner};
use super::xml::{self, Item};
use crate::db::{ChangeSet, Row};
use crate::AppState;
use anyhow::{anyhow, bail, Result};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Entries written per call.
const BATCH: usize = 2000;

/// Where an entry of a type goes: tile, slot → field, and whether it keeps periods.
type Target = (String, HashMap<String, Option<String>>, bool);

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

pub struct Job {
    pub user_id: String,
    pub path: PathBuf,
    pub progress: Progress,
}

pub(super) fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    crate::lock(m)
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct Created {
    pub key: String,
    pub tile_id: String,
    /// Slot id → id of the field made for it.
    pub fields: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct Progress {
    /// `analyzed`, `running`, `done` or `failed`.
    pub state: String,
    /// `reading` the file, then `writing` the entries.
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// In the trash or erased for good: not brought back.
    pub skipped: usize,
    /// Samples left out (double recorded sleep, incomplete blood pressure…).
    pub ignored: u64,
    pub created: Vec<Created>,
    pub error: Option<String>,
}

// ---------- reading the file ----------

/// Streams the export: the zip from the Health app (`export.xml` inside) or the XML alone.
pub fn read_export(path: &Path, on: impl FnMut(Item)) -> Result<u64> {
    let mut file = std::fs::File::open(path)?;
    let mut magic = [0u8; 2];
    let n = file.read(&mut magic)?;
    drop(file);
    if n == 2 && &magic == b"PK" {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)
            .map_err(|_| anyhow!("not a zip file"))?;
        let name = (0..zip.len())
            .filter_map(|i| {
                zip.name_for_index(i)
                    .and_then(|n| n.ok())
                    .map(|n| (i, n.to_string()))
            })
            .find(|(_, n)| {
                let n = n.to_lowercase();
                n == "export.xml" || n.ends_with("/export.xml")
            })
            .map(|(i, _)| i)
            .ok_or_else(|| anyhow!("no export.xml in this file"))?;
        let entry = zip.by_index(name)?;
        xml::read(BufReader::with_capacity(1 << 20, entry), on)
    } else {
        let f: Box<dyn BufRead> = Box::new(BufReader::with_capacity(
            1 << 20,
            std::fs::File::open(path)?,
        ));
        xml::read(f, on)
    }
}

/// The types the file holds, for the choice screen.
pub fn scan(path: &Path) -> Result<Scan> {
    let mut s = Scanner::default();
    read_export(path, |i| s.add(&i))?;
    Ok(s.result())
}

// ---------- what is asked ----------

#[derive(Debug, Clone, Deserialize)]
pub struct NewField {
    pub slot: String,
    pub name: String,
    pub unit: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewTile {
    pub name: String,
    pub icon: Option<String>,
    pub group: Option<String>,
    pub fields: Vec<NewField>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Mapping {
    /// An existing tile, or…
    pub tile_id: Option<String>,
    /// …a new one.
    pub create: Option<NewTile>,
    /// Slot id → field id of the tile (null: value not kept).
    #[serde(default)]
    pub fields: HashMap<String, Option<String>>,
    /// `each`, `day-sum` or `day-avg`.
    #[serde(default)]
    pub aggregation: String,
    /// The tile keeps periods (the entry gets an end).
    #[serde(default)]
    pub span: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct FilterRequest {
    pub from: Option<String>,
    pub to: Option<String>,
    #[serde(default)]
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RunRequest {
    /// By key of type (see the scan).
    pub mapping: HashMap<String, Mapping>,
    #[serde(default)]
    pub filter: FilterRequest,
    /// Bring back the samples the person had erased for good (their erasure is lifted).
    #[serde(default)]
    pub restore_erased: bool,
}

// ---------- the import itself ----------

/// Id of the entry made from a sample: the app's recipe (`healthEventId`).
pub fn event_id(tile_id: &str, uid: &str) -> String {
    crate::name_uuid(&format!("lifelog-health\n{tile_id}\n{uid}"))
}

/// A number written the way JavaScript's `JSON.stringify` writes it.
fn js_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn measures_json(values: &[(String, f64)]) -> Option<String> {
    (!values.is_empty()).then(|| {
        let body: Vec<String> = values
            .iter()
            .map(|(k, v)| format!("{}:{}", json!(k), js_num(*v)))
            .collect();
        format!("{{{}}}", body.join(","))
    })
}

fn iso_now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn tile_rows(
    state: &AppState,
    n: &NewTile,
    span: bool,
    order: f64,
) -> (Row, Vec<Row>, HashMap<String, String>) {
    let now = iso_now();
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
        ("size", Value::Null),
        ("show_next", Value::Null),
        ("span", if span { json!(1) } else { Value::Null }),
        ("display", Value::Null),
        ("manual", json!(0)),
        ("grp", json!(n.group)),
        ("pinned", Value::Null),
        ("hide_log", Value::Null),
        ("created_at", json!(now)),
        ("updated_at", json!(state.hlc.now())),
        ("deleted_at", Value::Null),
        ("device_id", json!(crate::hlc::SERVER_DEVICE)),
    ] {
        t.insert(k.into(), v);
    }
    let mut ids = HashMap::new();
    let mut fields = Vec::new();
    for (i, f) in n.fields.iter().enumerate() {
        let id = uuid::Uuid::now_v7().to_string();
        ids.insert(f.slot.clone(), id.clone());
        let mut r = Row::new();
        for (k, v) in [
            ("id", json!(id)),
            ("tile_id", json!(tid)),
            ("name", json!(f.name)),
            ("unit", json!(f.unit)),
            ("sort_order", json!(i as f64)),
            ("created_at", json!(now)),
            ("updated_at", json!(state.hlc.now())),
            ("deleted_at", Value::Null),
            ("device_id", json!(crate::hlc::SERVER_DEVICE)),
        ] {
            r.insert(k.into(), v);
        }
        fields.push(r);
    }
    (t, fields, ids)
}

fn set(job: &Arc<Mutex<Job>>, f: impl FnOnce(&mut Progress)) {
    f(&mut lock(job).progress);
}

/// Runs an import to its end; the progress is kept in the job.
pub async fn run(state: AppState, job: Arc<Mutex<Job>>, req: RunRequest) {
    let result = run_inner(&state, &job, req).await;
    set(&job, |p| match result {
        Ok(()) => p.state = "done".into(),
        Err(e) => {
            tracing::warn!("Apple Health import: {e:#}");
            p.state = "failed".into();
            p.error = Some(format!("{e:#}"));
        }
    });
    let path = lock(&job).path.clone();
    let _ = std::fs::remove_file(path);
    // The same outing may be there already from another source: one entry.
    let uid = lock(&job).user_id.clone();
    if let Err(e) = crate::dedupe::merge_duplicates(&state, &uid, None).await {
        tracing::warn!("Apple Health import, merging duplicates: {e:#}");
    }
}

async fn run_inner(state: &AppState, job: &Arc<Mutex<Job>>, req: RunRequest) -> Result<()> {
    let (uid, path) = {
        let j = lock(job);
        (j.user_id.clone(), j.path.clone())
    };
    // Checks, then the tiles to create, once.
    let mut targets: HashMap<String, Target> = HashMap::new();
    let mut setup = ChangeSet::default();
    let mut created = Vec::new();
    let existing = state.db.tile_count(&uid).await? as f64;
    let mut keys: Vec<&String> = req.mapping.keys().collect();
    keys.sort();
    for (i, key) in keys.into_iter().enumerate() {
        let m = &req.mapping[key];
        if let Some(n) = &m.create {
            let (t, fs, ids) = tile_rows(state, n, m.span, existing + i as f64);
            let tid = t["id"].as_str().unwrap_or_default().to_string();
            targets.insert(
                key.clone(),
                (
                    tid.clone(),
                    ids.iter()
                        .map(|(s, f)| (s.clone(), Some(f.clone())))
                        .collect(),
                    m.span,
                ),
            );
            created.push(Created {
                key: key.clone(),
                tile_id: tid,
                fields: ids,
            });
            setup.tile.push(t);
            setup.tile_field.extend(fs);
        } else if let Some(t) = &m.tile_id {
            if !state.db.tile_exists(&uid, t).await? {
                bail!("unknown tile for {key}");
            }
            targets.insert(key.clone(), (t.clone(), m.fields.clone(), m.span));
        }
    }
    if !setup.is_empty() {
        state.db.apply_with(&uid, &setup, false).await?;
    }
    let aggregations: HashMap<String, Aggregation> = targets
        .keys()
        .map(|k| (k.clone(), Aggregation::parse(&req.mapping[k].aggregation)))
        .collect();
    set(job, |p| {
        p.state = "running".into();
        p.phase = "reading".into();
        p.total = 0;
        p.created = created;
    });
    // One pass over the file keeps what the chosen types need.
    let filter = Filter {
        from: req.filter.from.clone().filter(|s| !s.is_empty()),
        to: req.filter.to.clone().filter(|s| !s.is_empty()),
        sources: req.filter.sources.clone(),
    };
    let mut collector = tokio::task::spawn_blocking(move || -> Result<Collector> {
        let mut c = Collector::new(aggregations, filter);
        read_export(&path, |i| c.add(i))?;
        Ok(c)
    })
    .await??;
    set(job, |p| p.phase = "writing".into());
    let mut purged = state.db.purged_event_ids(&uid).await?;
    let mut keys: Vec<String> = targets.keys().cloned().collect();
    keys.sort();
    let mut all: Vec<(String, Vec<super::collect::HealthEvent>)> = Vec::new();
    for key in keys {
        let out = collector.entries(&key);
        set(job, |p| {
            p.ignored += out.ignored;
            p.total += out.entries.len();
        });
        all.push((key, out.entries));
    }
    drop(collector);
    if req.restore_erased && !purged.is_empty() {
        let tiles = targets
            .iter()
            .map(|(k, t)| (k.clone(), t.0.clone()))
            .collect();
        purged = lift_erased(state, &uid, &tiles, &all, purged).await?;
    }
    for (key, entries) in all {
        let (tile, fields, span) = &targets[&key];
        write_type(
            state, job, &uid, &purged, &key, tile, fields, *span, entries,
        )
        .await?;
    }
    Ok(())
}

/// Lifts the erasure of the entries this file would make (the ones the person chose to bring
/// back), so that they are written like any other. Returns the ids still erased.
async fn lift_erased(
    state: &AppState,
    uid: &str,
    tiles: &HashMap<String, String>,
    all: &[(String, Vec<super::collect::HealthEvent>)],
    purged: HashSet<String>,
) -> Result<HashSet<String>> {
    let mut lift = Vec::new();
    for (key, entries) in all {
        let tile = &tiles[key];
        for e in entries {
            let id = event_id(tile, &e.uid);
            if purged.contains(&id) {
                lift.push(id);
            }
        }
    }
    lift.sort();
    lift.dedup();
    // Newer than every erasure it lifts, whatever the clock of the device that erased.
    if let Some(stamp) = state.db.erasure_stamp(uid).await? {
        state.hlc.receive(&stamp);
    }
    let at = state.hlc.now();
    // In batches, like the writes: one huge transaction would hold the sequence lock too long.
    for chunk in lift.chunks(BATCH) {
        let mut changes = ChangeSet::default();
        for id in chunk {
            let mut r = Row::new();
            for (k, v) in [
                ("id", json!(id)),
                ("tbl", json!("event")),
                ("updated_at", json!(at)),
                ("device_id", json!(crate::hlc::SERVER_DEVICE)),
                ("lifted", json!(1)),
            ] {
                r.insert(k.into(), v);
            }
            changes.purge.push(r);
        }
        state.db.apply_with(uid, &changes, false).await?;
    }
    let lifted: HashSet<String> = lift.into_iter().collect();
    Ok(purged.into_iter().filter(|i| !lifted.contains(i)).collect())
}

#[allow(clippy::too_many_arguments)]
async fn write_type(
    state: &AppState,
    job: &Arc<Mutex<Job>>,
    uid: &str,
    purged: &HashSet<String>,
    key: &str,
    tile: &str,
    fields: &HashMap<String, Option<String>>,
    span: bool,
    entries: Vec<super::collect::HealthEvent>,
) -> Result<()> {
    debug_assert!(kind_of_key(key) != Kind::Sleep || slots_of(key).is_empty());
    // Entries a merge moved here keep their old id: found by the sample they come from.
    let mut origins: Option<HashMap<String, String>> = None;
    for chunk in entries.chunks(BATCH) {
        let items: Vec<(
            String,
            &super::collect::HealthEvent,
            String,
            Option<String>,
            String,
        )> = chunk
            .iter()
            .map(|e| {
                let values: Vec<(String, f64)> = e
                    .values
                    .iter()
                    .filter_map(|(slot, v)| fields.get(*slot).cloned().flatten().map(|f| (f, *v)))
                    .collect();
                let measures = measures_json(&values);
                let end = if span { e.end.clone() } else { None };
                let hash = format!(
                    "{}|{}",
                    end.clone().unwrap_or_default(),
                    measures.clone().unwrap_or_else(|| "{}".into())
                );
                (
                    event_id(tile, &e.uid),
                    e,
                    hash,
                    measures,
                    end.unwrap_or_default(),
                )
            })
            .collect();
        let ids: Vec<String> = items.iter().map(|i| i.0.clone()).collect();
        let mut rows = state.db.events_by_ids(uid, &ids).await?;
        if items
            .iter()
            .any(|i| !rows.contains_key(&i.0) && !purged.contains(&i.0))
            && origins.is_none()
        {
            origins = Some(state.db.health_origins(uid, tile).await?);
        }
        let mut moved = Vec::new();
        for (id, e, _, _, _) in &items {
            if !rows.contains_key(id) && !purged.contains(id) {
                if let Some(old) = origins
                    .as_ref()
                    .and_then(|o| o.get(&format!("{key}\n{}", e.uid)))
                {
                    moved.push(old.clone());
                }
            }
        }
        if !moved.is_empty() {
            rows.extend(state.db.events_by_ids(uid, &moved).await?);
        }
        let mut changes = ChangeSet::default();
        let (mut added, mut updated, mut unchanged, mut skipped) = (0, 0, 0, 0);
        let mut seen = HashSet::new();
        for (id, e, hash, measures, end) in &items {
            if !seen.insert(id.clone()) {
                continue;
            }
            let existing = rows.get(id).or_else(|| {
                origins
                    .as_ref()
                    .and_then(|o| o.get(&format!("{key}\n{}", e.uid)))
                    .and_then(|old| rows.get(old))
            });
            let source = json!({ "health": key, "uid": e.uid, "h": hash }).to_string();
            let end = (!end.is_empty()).then(|| end.clone());
            match existing {
                None if purged.contains(id) => skipped += 1,
                None => {
                    added += 1;
                    let mut r = Row::new();
                    for (k, v) in [
                        ("id", json!(id)),
                        ("tile_id", json!(tile)),
                        ("occurred_at", json!(e.start)),
                        ("tz_offset", json!(e.tz)),
                        ("measures", json!(measures)),
                        ("note", json!(e.note)),
                        ("ended_at", json!(end)),
                        ("source", json!(source)),
                        ("created_at", json!(iso_now())),
                        ("updated_at", json!(state.hlc.now())),
                        ("deleted_at", Value::Null),
                        ("device_id", json!(crate::hlc::SERVER_DEVICE)),
                    ] {
                        r.insert(k.into(), v);
                    }
                    changes.event.push(r);
                }
                Some(row) if !row["deleted_at"].is_null() => {
                    let _ = row;
                    skipped += 1;
                }
                Some(row) => {
                    let old = row["source"]
                        .as_str()
                        .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        .and_then(|v| v["h"].as_str().map(String::from));
                    if old.as_deref() == Some(hash.as_str()) {
                        unchanged += 1;
                    } else {
                        updated += 1;
                        let mut r = row.clone();
                        for (k, v) in [
                            ("occurred_at", json!(e.start)),
                            ("tz_offset", json!(e.tz)),
                            ("measures", json!(measures)),
                            ("ended_at", json!(end)),
                            ("source", json!(source)),
                            ("updated_at", json!(state.hlc.now())),
                            ("device_id", json!(crate::hlc::SERVER_DEVICE)),
                        ] {
                            r.insert(k.into(), v);
                        }
                        changes.event.push(r);
                    }
                }
            }
        }
        if !changes.is_empty() {
            state.db.apply_with(uid, &changes, false).await?;
        }
        set(job, |p| {
            p.done += chunk.len();
            p.added += added;
            p.updated += updated;
            p.unchanged += unchanged;
            p.skipped += skipped;
        });
    }
    Ok(())
}

impl crate::db::Db {
    /// These entries of the user, by id.
    pub async fn events_by_ids(
        &self,
        user_id: &str,
        ids: &[String],
    ) -> Result<HashMap<String, Row>> {
        let mut out = HashMap::new();
        if ids.is_empty() {
            return Ok(out);
        }
        let marks: Vec<String> = (0..ids.len()).map(|i| format!("${}", i + 2)).collect();
        let sql = format!(
            "SELECT * FROM event WHERE user_id = $1 AND id IN ({})",
            marks.join(",")
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(user_id);
        for id in ids {
            q = q.bind(id);
        }
        for r in q.fetch_all(&self.pool).await? {
            let row = crate::db::decode("event", &r)?;
            if let Some(id) = row["id"].as_str() {
                out.insert(id.to_string(), row.clone());
            }
        }
        Ok(out)
    }

    /// The samples a tile already holds, `"<type key>\n<sample uid>"` → entry id.
    pub async fn health_origins(
        &self,
        user_id: &str,
        tile_id: &str,
    ) -> Result<HashMap<String, String>> {
        use sqlx::Row as _;
        let rows = sqlx::query("SELECT id, source FROM event WHERE user_id = $1 AND tile_id = $2 AND source LIKE '%\"health\":%'")
            .bind(user_id)
            .bind(tile_id)
            .fetch_all(&self.pool)
            .await?;
        let mut out = HashMap::new();
        for r in rows {
            let id: String = r.try_get("id")?;
            let source: Option<String> = r.try_get("source")?;
            if let Some(v) = source.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                if let (Some(k), Some(u)) = (v["health"].as_str(), v["uid"].as_str()) {
                    out.insert(format!("{k}\n{u}"), id);
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_numbers_like_javascript() {
        assert_eq!(js_num(5.0), "5");
        assert_eq!(js_num(5.95), "5.95");
        assert_eq!(js_num(-3.5), "-3.5");
        assert_eq!(
            measures_json(&[("a".into(), 300.0), ("b".into(), 5.5)]).as_deref(),
            Some(r#"{"a":300,"b":5.5}"#)
        );
        assert_eq!(measures_json(&[]), None);
    }

    #[test]
    fn ids_follow_the_apps_recipe() {
        assert_eq!(event_id("t", "u"), event_id("t", "u"));
        assert_ne!(event_id("t", "u"), event_id("t2", "u"));
        // Computed with the app's `nameUuid`: an entry the app imported is recognised, not duplicated.
        assert_eq!(
            event_id("t1", "workout|HKWorkoutActivityTypeRunning|2026-12-03T17:00:00.000Z|2026-12-03T17:30:00.000Z|Watch"),
            "69591b7e-3c56-86b4-b7ed-7d70fddfd9ab"
        );
    }
}
