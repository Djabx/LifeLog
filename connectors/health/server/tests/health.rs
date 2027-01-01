//! Import of an Apple Health export: sent, summarised, then imported in the background.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::http::StatusCode;
use common::contract::{self, More, Subject};
use common::*;
use serde_json::{json, Value};
use std::io::Write;

const XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="fr_FR">
 <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Balance" unit="kg" startDate="2026-12-03 07:00:00 +0100" endDate="2026-12-03 07:00:00 +0100" value="80.5"/>
 <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Balance" unit="lb" startDate="2026-12-04 07:00:00 +0100" endDate="2026-12-04 07:00:00 +0100" value="176"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" startDate="2026-12-03 10:00:00 +0100" endDate="2026-12-03 10:05:00 +0100" value="100"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="iPhone" unit="count" startDate="2026-12-03 11:00:00 +0100" endDate="2026-12-03 11:05:00 +0100" value="50"/>
 <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Watch" unit="count" startDate="2026-12-03 10:00:00 +0100" endDate="2026-12-03 10:05:00 +0100" value="120"/>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 18:30:00 +0100" sourceName="Watch">
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5000" unit="m"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="300" unit="kcal"/>
 </Workout>
</HealthData>"#;

fn zip_of(xml: &str) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file(
        "apple_health_export/export.xml",
        zip::write::SimpleFileOptions::default(),
    )
    .unwrap();
    zip.write_all(xml.as_bytes()).unwrap();
    zip.finish().unwrap().into_inner()
}

async fn send(c: &Client, body: Vec<u8>) -> (StatusCode, Value) {
    let (s, _, v) = c.raw("POST", "/api/v1/import/health", body, &[]).await;
    (s, serde_json::from_slice(&v).unwrap_or(Value::Null))
}

async fn wait_done(c: &Client, id: &str) -> Value {
    for _ in 0..200 {
        let (s, v, _) = c
            .req("GET", &format!("/api/v1/import/health/{id}"), None, None)
            .await;
        assert_eq!(s, StatusCode::OK);
        if v["state"] == "done" || v["state"] == "failed" {
            return v;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("import did not finish");
}

async fn pull(c: &Client) -> Value {
    c.req("GET", "/api/v1/changes?since=0&limit=2000", None, None)
        .await
        .1["changes"]
        .clone()
}

fn create(name: &str, slots: &[(&str, &str)]) -> Value {
    let fields: Vec<Value> = slots
        .iter()
        .map(|(s, u)| json!({ "slot": s, "name": s, "unit": u }))
        .collect();
    json!({ "create": { "name": name, "icon": "❤️", "group": "Apple Health", "fields": fields } })
}

const STEPS: &str = "HKQuantityTypeIdentifierStepCount";
const MASS: &str = "HKQuantityTypeIdentifierBodyMass";
const RUN: &str = "workout:HKWorkoutActivityTypeRunning";

#[tokio::test]
async fn sends_summarises_and_imports_an_export() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let (s, v) = send(&c, zip_of(XML)).await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        let id = v["id"].as_str().unwrap().to_string();
        assert_eq!(v["scan"]["total"], 6, "{url}");
        assert_eq!(v["scan"]["types"][0]["key"], STEPS, "{url}");
        assert_eq!(
            v["scan"]["sources"],
            json!(["Balance", "Watch", "iPhone"]),
            "{url}"
        );

        let mut mapping = json!({});
        mapping[STEPS] = {
            let mut m = create("Pas", &[("value", "")]);
            m["aggregation"] = json!("day-sum");
            m
        };
        mapping[MASS] = {
            let mut m = create("Poids", &[("value", "kg")]);
            m["aggregation"] = json!("each");
            m
        };
        mapping[RUN] = {
            let mut m = create(
                "Course",
                &[("distance", "km"), ("duration", "min"), ("energy", "kcal")],
            );
            m["aggregation"] = json!("each");
            m["span"] = json!(true);
            m
        };
        let run = format!("/api/v1/import/health/{id}/run");
        assert_eq!(
            c.req("POST", &run, Some(json!({ "mapping": mapping })), None)
                .await
                .0,
            StatusCode::ACCEPTED,
            "{url}"
        );
        assert_eq!(
            c.req("POST", &run, Some(json!({ "mapping": mapping })), None)
                .await
                .0,
            StatusCode::CONFLICT,
            "{url}"
        );
        let p = wait_done(&c, &id).await;
        assert_eq!(p["state"], "done", "{url} {p}");
        // 2 weights, 1 day of steps (the phone saw more than the Watch), 1 run.
        assert_eq!(
            (p["added"].as_u64(), p["ignored"].as_u64()),
            (Some(4), Some(1)),
            "{url} {p}"
        );
        assert_eq!(p["created"].as_array().unwrap().len(), 3, "{url}");

        let ch = pull(&c).await;
        assert_eq!(ch["tile"].as_array().unwrap().len(), 3, "{url}");
        let events = ch["event"].as_array().unwrap();
        let run_entry = events
            .iter()
            .find(|e| e["ended_at"].as_str().is_some())
            .unwrap();
        assert_eq!(
            run_entry["occurred_at"], "2026-12-03T17:00:00.000Z",
            "{url}"
        );
        assert_eq!(run_entry["ended_at"], "2026-12-03T17:30:00.000Z", "{url}");
        let src: Value = serde_json::from_str(run_entry["source"].as_str().unwrap()).unwrap();
        assert_eq!(src["health"], RUN, "{url}");
        assert_eq!(src["h"], run_entry_hash(run_entry), "{url}");
        // 176 lb in kg.
        assert!(
            events
                .iter()
                .any(|e| e["measures"].as_str().is_some_and(|m| m.contains("79.83"))),
            "{url}"
        );

        // The same file again: nothing new, even with the tiles chosen by id.
        let (_, v) = send(&c, zip_of(XML)).await;
        let id2 = v["id"].as_str().unwrap().to_string();
        let created = p["created"].as_array().unwrap();
        let by_key = |k: &str| created.iter().find(|x| x["key"] == k).unwrap().clone();
        let mut again = json!({});
        for (k, agg, span) in [
            (STEPS, "day-sum", false),
            (MASS, "each", false),
            (RUN, "each", true),
        ] {
            let cr = by_key(k);
            again[k] = json!({ "tile_id": cr["tile_id"], "fields": cr["fields"], "aggregation": agg, "span": span });
        }
        c.req(
            "POST",
            &format!("/api/v1/import/health/{id2}/run"),
            Some(json!({ "mapping": again })),
            None,
        )
        .await;
        let p2 = wait_done(&c, &id2).await;
        assert_eq!(
            (p2["added"].as_u64(), p2["unchanged"].as_u64()),
            (Some(0), Some(4)),
            "{url} {p2}"
        );
    }
}

fn run_entry_hash(e: &Value) -> String {
    format!(
        "{}|{}",
        e["ended_at"].as_str().unwrap(),
        e["measures"].as_str().unwrap()
    )
}

#[tokio::test]
async fn refuses_what_is_not_an_export_other_peoples_imports_and_unknown_tiles() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        assert_eq!(
            send(&c, b"not an export".to_vec()).await.0,
            StatusCode::BAD_REQUEST,
            "{url}"
        );
        let (s, _) = send(&c, zip_of("<HealthData/>")).await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        let mut empty = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        empty
            .start_file("other.txt", zip::write::SimpleFileOptions::default())
            .unwrap();
        assert_eq!(
            send(&c, empty.finish().unwrap().into_inner()).await.0,
            StatusCode::BAD_REQUEST,
            "{url}"
        );
        // An export as a bare XML file works too.
        let (s, v) = send(&c, XML.as_bytes().to_vec()).await;
        assert_eq!(s, StatusCode::CREATED, "{url}");
        let id = v["id"].as_str().unwrap().to_string();
        let other = login(&state).await;
        assert_eq!(
            other
                .req("GET", &format!("/api/v1/import/health/{id}"), None, None)
                .await
                .0,
            StatusCode::NOT_FOUND,
            "{url}"
        );
        let bad = json!({ "mapping": { MASS: { "tile_id": "nope", "fields": {}, "aggregation": "each" } } });
        c.req(
            "POST",
            &format!("/api/v1/import/health/{id}/run"),
            Some(bad),
            None,
        )
        .await;
        assert_eq!(wait_done(&c, &id).await["state"], "failed", "{url}");
    }
}

#[tokio::test]
async fn an_import_stops_when_its_tile_goes_meanwhile() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        // More weights than one batch.
        let records: String = (0..2100)
            .map(|i| {
                let at = format!("2026-{:02}-{:02} {:02}:00:00 +0100", 1 + i / 672, 1 + i / 24 % 28, i % 24);
                format!(r#"<Record type="{MASS}" sourceName="Balance" unit="kg" startDate="{at}" endDate="{at}" value="80"/>"#)
            })
            .collect();
        let (_, v) = send(&c, zip_of(&format!("<HealthData>{records}</HealthData>"))).await;
        let id = v["id"].as_str().unwrap().to_string();
        let push = json!({ "changes": {
            "tile": [tile("w", "Weight", "1795600000000-0000-dev1")],
            "tile_field": [field("fw", "w", "Weight", "kg")],
        } });
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        trash_tile_at_first_event(&state, &url, "w").await;
        let m = json!({ "mapping": { MASS: { "tile_id": "w", "fields": { "value": "fw" }, "aggregation": "each" } } });
        c.req(
            "POST",
            &format!("/api/v1/import/health/{id}/run"),
            Some(m),
            None,
        )
        .await;
        let p = wait_done(&c, &id).await;
        assert_eq!(
            (&p["state"], &p["added"]),
            (&json!("failed"), &json!(2000)),
            "{url} {p}"
        );
        assert!(
            p["error"].as_str().unwrap().contains("import.tile_gone"),
            "{url} {p}"
        );
    }
}

#[tokio::test]
async fn an_entry_in_the_trash_or_erased_for_good_is_not_brought_back() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let (_, v) = send(&c, zip_of(XML)).await;
        let id = v["id"].as_str().unwrap().to_string();
        let mut m = create("Poids", &[("value", "kg")]);
        m["aggregation"] = json!("each");
        c.req("POST", &format!("/api/v1/import/health/{id}/run"), Some(json!({ "mapping": { MASS: m }, "filter": { "from": "2026-12-01", "to": "2026-12-31" } })), None).await;
        let p = wait_done(&c, &id).await;
        assert_eq!(p["added"], 2, "{url}");
        let ch = pull(&c).await;
        let tid = ch["tile"][0]["id"].clone();
        let fid = ch["tile_field"][0]["id"].clone();
        let events = ch["event"].as_array().unwrap().clone();
        let mut trashed = events[0].clone();
        trashed["deleted_at"] = json!("2026-12-09T10:00:00.000Z");
        trashed["updated_at"] = json!("9999999999999-0000-dev1");
        trashed["device_id"] = json!("dev1");
        let purge = json!({ "id": events[1]["id"], "tbl": "event", "updated_at": "9999999999999-0001-dev1", "device_id": "dev1" });
        assert_eq!(
            c.req(
                "POST",
                "/api/v1/changes",
                Some(json!({ "changes": { "event": [trashed], "purge": [purge] }})),
                None
            )
            .await
            .0,
            StatusCode::OK,
            "{url}"
        );
        let (_, v) = send(&c, zip_of(XML)).await;
        let id2 = v["id"].as_str().unwrap().to_string();
        let again = json!({ "mapping": { MASS: { "tile_id": tid, "fields": { "value": fid }, "aggregation": "each" } } });
        c.req(
            "POST",
            &format!("/api/v1/import/health/{id2}/run"),
            Some(again),
            None,
        )
        .await;
        let p = wait_done(&c, &id2).await;
        assert_eq!(
            (p["added"].as_u64(), p["skipped"].as_u64()),
            (Some(0), Some(2)),
            "{url} {p}"
        );

        // Asked to bring back what was erased: the erased sample returns (its erasure is lifted
        // and the lift reaches the devices), the one in the trash stays where it is.
        let (_, v) = send(&c, zip_of(XML)).await;
        let id3 = v["id"].as_str().unwrap().to_string();
        let restore = json!({ "mapping": { MASS: { "tile_id": tid, "fields": { "value": fid }, "aggregation": "each" } }, "restore_erased": true });
        c.req(
            "POST",
            &format!("/api/v1/import/health/{id3}/run"),
            Some(restore),
            None,
        )
        .await;
        let p = wait_done(&c, &id3).await;
        assert_eq!(
            (p["added"].as_u64(), p["skipped"].as_u64()),
            (Some(1), Some(1)),
            "{url} {p}"
        );
        let ch = pull(&c).await;
        let lifted: Vec<_> = ch["purge"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["lifted"] == 1)
            .collect();
        assert_eq!(lifted.len(), 1, "{url} {}", ch["purge"]);
        assert_eq!(lifted[0]["id"], events[1]["id"], "{url}");
    }
}

/// The export for the rules every connector follows (`common/contract.rs`).
struct Contract(More);

impl Subject for Contract {
    const ID: &'static str = "health";
    const UNIT: &'static str = "kg";

    async fn start() -> (Self, Client) {
        let c = login(&state_with(|_| {}).await).await;
        (Contract(More::default()), c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        let one_more = r#" <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Balance" unit="kg" startDate="2026-12-05 07:00:00 +0100" endDate="2026-12-05 07:00:00 +0100" value="80.1"/>
</HealthData>"#;
        let xml = if self.0.is_on() {
            XML.replace("</HealthData>", one_more)
        } else {
            XML.to_string()
        };
        let run = json!({ "mapping": { MASS: {
            "tile_id": tile, "fields": { "value": contract::field_of(tile) }, "aggregation": "each"
        } } });
        contract::import(c, Self::ID, zip_of(&xml), run).await;
    }
    async fn read_again(&self, c: &Client, tile: &str) {
        self.read(c, tile).await;
    }
    fn one_more(&self) {
        self.0.on();
    }
}

contract!(Contract);

#[tokio::test]
async fn values_are_converted_to_the_unit_of_the_field_chosen() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let at = "1795600000000-0000-dev1";
        let push = json!({ "changes": {
            "tile": [tile("w", "Weight", at), tile("r", "Run", at)],
            "tile_field": [
                field("lb", "w", "Weight", "[lb_av]"),
                field("mi", "r", "Distance", "[mi_i]"),
                field("h", "r", "Time", "h"),
                field("kg", "r", "Load", "kg"),
            ],
        } });
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        let (_, v) = send(&c, zip_of(XML)).await;
        let id = v["id"].as_str().unwrap().to_string();
        let mut mapping = json!({});
        mapping[MASS] =
            json!({ "tile_id": "w", "fields": { "value": "lb" }, "aggregation": "each" });
        // Calories do not go in a field in kilograms, even when asked to.
        mapping[RUN] = json!({ "tile_id": "r", "aggregation": "each",
            "fields": { "distance": "mi", "duration": "h", "energy": "kg" } });
        let run = format!("/api/v1/import/health/{id}/run");
        c.req("POST", &run, Some(json!({ "mapping": mapping })), None)
            .await;
        let p = wait_done(&c, &id).await;
        assert_eq!(p["state"], "done", "{url} {p}");
        let ch = pull(&c).await;
        let of = |tile: &str| -> Vec<Value> {
            ch["event"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|e| e["tile_id"] == tile)
                .map(|e| serde_json::from_str(e["measures"].as_str().unwrap()).unwrap())
                .collect()
        };
        // 176 lb, read in kilograms, then back in pounds.
        assert!(
            of("w").iter().any(|m| m["lb"] == 176.0),
            "{url} {:?}",
            of("w")
        );
        let runs = of("r");
        assert_eq!(runs.len(), 1, "{url}");
        assert_eq!(runs[0]["h"], 0.5, "{url}");
        assert!(
            runs[0]["mi"].as_f64().is_some() && runs[0]["kg"].is_null(),
            "{url} {runs:?}"
        );

        // The field is now in kilometres, and the person noted a load: importing again corrects
        // the distance and leaves the load.
        let now = format!(
            "{:013}-0000-dev1",
            chrono::Utc::now().timestamp_millis() + 1
        );
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let mut event = ch["event"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["tile_id"] == "r")
            .unwrap()
            .clone();
        let mut m = runs[0].clone();
        m["kg"] = json!(12.0);
        event["measures"] = json!(m.to_string());
        event["updated_at"] = json!(now);
        let mut km = field("mi", "r", "Distance", "km");
        km["updated_at"] = json!(now);
        let push = json!({ "changes": { "event": [event], "tile_field": [km] } });
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");
        let (_, v) = send(&c, zip_of(XML)).await;
        let id = v["id"].as_str().unwrap().to_string();
        let run = format!("/api/v1/import/health/{id}/run");
        c.req("POST", &run, Some(json!({ "mapping": mapping })), None)
            .await;
        let p = wait_done(&c, &id).await;
        assert_eq!(p["updated"], 1, "{url} {p}");
        let ch = pull(&c).await;
        let event = ch["event"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["tile_id"] == "r")
            .unwrap();
        let m: Value = serde_json::from_str(event["measures"].as_str().unwrap()).unwrap();
        assert_eq!(m, json!({ "mi": 5, "h": 0.5, "kg": 12.0 }), "{url}");
    }
}
