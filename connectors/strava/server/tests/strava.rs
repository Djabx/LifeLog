//! Import of a Strava data export: the zip is sent, summarised, then imported in the background.

#[path = "../../../../server/tests/common/mod.rs"]
mod common;

use axum::http::StatusCode;
use common::contract::{self, More, Subject};
use common::*;
use serde_json::{json, Value};
use std::io::Write;

fn gpx(name: &str, lat0: f64, day: u32) -> String {
    let pts: String = (0..4)
        .map(|i| {
            format!(
                r#"<trkpt lat="{:.4}" lon="2.0"><ele>{}</ele><time>2026-12-{day:02}T08:{:02}:00Z</time></trkpt>"#,
                lat0 + f64::from(i) * 0.001,
                100 + i * 10,
                i * 5
            )
        })
        .collect();
    format!(r#"<gpx><trk><name>{name}</name><trkseg>{pts}</trkseg></trk></gpx>"#)
}

fn gzip(b: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    e.write_all(b).unwrap();
    e.finish().unwrap()
}

/// A French export: 3 trace files (one gzip-compressed), a manual activity and a broken file.
fn export() -> Vec<u8> {
    export_with(false)
}

/// The same, with one more ride if asked.
fn export_with(more: bool) -> Vec<u8> {
    let header = "ID de l'activité,Date de l'activité,Nom de l'activité,Type d'activité,Description de l'activité,Temps écoulé,Distance,Fréquence cardiaque max.,Effort relatif,Déplacement-transport,Note privée sur les activités,Matériel utilisé pour l'activité,Nom du fichier";
    let rows = [
        r#"101,"1 déc. 2026, 08:00:00","Course, le matin",Course à pied,"",900,"0,3",,,false,,,activities/101.gpx"#,
        r#"102,"2 déc. 2026, 08:00:00",Footing,Course à pied,"",900,"0,3",,,false,,,activities/102.gpx.gz"#,
        r#"103,"3 déc. 2026, 08:00:00",Sortie vélo,Vélo,"",900,"0,3",,,false,,,activities/103.gpx"#,
        r#"104,"4 déc. 2026, 08:00:00",Yoga,Yoga,"",900,0,,,false,,,"#,
        r#"105,"5 déc. 2026, 08:00:00",Cassée,Vélo,"",900,0,,,false,,,activities/105.gpx"#,
    ];
    let mut rows = rows.to_vec();
    if more {
        rows.push(
            r#"106,"6 déc. 2026, 08:00:00",Encore,Vélo,"",900,"0,3",,,false,,,activities/106.gpx"#,
        );
    }
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opt = zip::write::SimpleFileOptions::default();
    zip.start_file("activities.csv", opt).unwrap();
    zip.write_all(format!("{header}\n{}\n", rows.join("\n")).as_bytes())
        .unwrap();
    for (name, data) in [
        ("activities/101.gpx", gpx("Matin", 48.0, 1).into_bytes()),
        (
            "activities/102.gpx.gz",
            gzip(gpx("Footing", 48.1, 2).as_bytes()),
        ),
        ("activities/103.gpx", gpx("Vélo", 48.2, 3).into_bytes()),
        ("activities/105.gpx", b"not a trace".to_vec()),
        ("activities/106.gpx", gpx("Encore", 48.3, 6).into_bytes()),
    ] {
        zip.start_file(name, opt).unwrap();
        zip.write_all(&data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

async fn pull(c: &Client) -> Value {
    c.req("GET", "/api/v1/changes?since=0&limit=2000", None, None)
        .await
        .1["changes"]
        .clone()
}

async fn wait_done(c: &Client, id: &str) -> Value {
    for _ in 0..200 {
        let (s, v, _) = c
            .req("GET", &format!("/api/v1/import/strava/{id}"), None, None)
            .await;
        assert_eq!(s, StatusCode::OK);
        if v["state"] == "done" || v["state"] == "failed" {
            return v;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("import did not finish");
}

fn mapping(existing: &str, field: &str) -> Value {
    json!({
        "keep_files": true,
        "mapping": {
            "Course à pied": { "create": { "name": "Course à pied", "icon": "🏃", "group": "Strava", "fields": ["Distance", "Durée", "Dénivelé"] } },
            "Vélo": { "tile_id": existing, "fields": { "distance": { "id": field, "factor": 1000.0 } } },
            "Yoga": { "create": { "name": "Yoga", "icon": null, "group": "Strava", "fields": ["Distance", "Durée", "Dénivelé"] } }
        }
    })
}

#[tokio::test]
async fn sends_summarises_and_imports_an_export() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data = json!({ "changes": {
            "tile": [tile("tv", "Vélo", "1795600000000-0000-dev1")],
            "tile_field": [field("fv", "tv", "Distance", "m")],
        }});
        assert_eq!(
            c.req("POST", "/api/v1/changes", Some(data), None).await.0,
            StatusCode::OK
        );

        let (s, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
        let v: Value = serde_json::from_slice(&v).unwrap();
        assert_eq!(s, StatusCode::CREATED, "{url} {v}");
        let id = v["id"].as_str().unwrap().to_string();
        let sum = &v["summary"];
        assert_eq!(
            (sum["activities"].as_u64(), sum["with_file"].as_u64()),
            (Some(5), Some(4)),
            "{url}"
        );
        assert_eq!(
            sum["types"][0],
            json!({ "type": "Course à pied", "count": 2, "with_file": 2 }),
            "{url}"
        );
        assert_eq!(sum["first"], "2026-12-01T08:00:00.000Z");

        let (s, _, _) = c
            .req(
                "POST",
                &format!("/api/v1/import/strava/{id}/run"),
                Some(mapping("tv", "fv")),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::ACCEPTED, "{url}");
        // Started twice: refused.
        let (again, _, _) = c
            .req(
                "POST",
                &format!("/api/v1/import/strava/{id}/run"),
                Some(mapping("tv", "fv")),
                None,
            )
            .await;
        assert_eq!(again, StatusCode::CONFLICT, "{url}");
        let p = wait_done(&c, &id).await;
        assert_eq!(p["state"], "done", "{url} {p}");
        assert_eq!(
            (
                p["added"].as_u64(),
                p["no_file"].as_u64(),
                p["unreadable"].as_u64()
            ),
            (Some(3), Some(1), Some(1)),
            "{url} {p}"
        );
        assert_eq!(p["tiles_created"], 2, "{url}");
        assert_eq!(p["files_kept"], 3, "{url}");
        assert_eq!(p["unreadable_names"], json!(["105"]), "{url}");

        let ch = pull(&c).await;
        let events = ch["event"].as_array().unwrap();
        assert_eq!(events.len(), 3, "{url}");
        let first = events
            .iter()
            .find(|e| e["note"] == "Course, le matin")
            .expect("named after the activity");
        assert_eq!(first["occurred_at"], "2026-12-01T08:00:00.000Z");
        assert_eq!(
            first["tz_offset"], 0,
            "{url}: the server zone (UTC by default) says the local time"
        );
        let measures: Value = serde_json::from_str(first["measures"].as_str().unwrap()).unwrap();
        let values: Vec<f64> = measures
            .as_object()
            .unwrap()
            .values()
            .map(|v| v.as_f64().unwrap())
            .collect();
        assert_eq!(
            values.len(),
            3,
            "distance, duration, elevation gain: {measures}"
        );
        assert!(values.iter().any(|v| (0.3..0.5).contains(v)), "{measures}");
        let src: Value = serde_json::from_str(first["source"].as_str().unwrap()).unwrap();
        assert_eq!(
            (
                src["trace"].as_str(),
                src["uid"].as_str(),
                src["from"].as_str()
            ),
            (Some("gpx"), Some("strava:101"), Some("strava"))
        );
        // The existing tile got metres (factor 1000), and only the distance.
        let bike = events.iter().find(|e| e["tile_id"] == "tv").unwrap();
        let m: Value = serde_json::from_str(bike["measures"].as_str().unwrap()).unwrap();
        assert_eq!(
            m.as_object().unwrap().keys().collect::<Vec<_>>(),
            vec!["fv"]
        );
        assert!(m["fv"].as_f64().unwrap() > 300.0, "{m}");
        // The tiles it created hold three fields each, in a group.
        let created: Vec<&Value> = ch["tile"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t["grp"] == "Strava")
            .collect();
        assert_eq!(created.len(), 2, "{url}");
        // The tag list mirrors the group, for clients that read tags.
        assert!(
            created.iter().all(|t| t["tags"] == r#"["Strava"]"#),
            "{url}"
        );
        assert_eq!(ch["tile_field"].as_array().unwrap().len(), 1 + 6, "{url}");
        // Each entry has its inflated trace attached, and the file is served back.
        let atts = ch["attachment"].as_array().unwrap();
        assert_eq!(atts.len(), 3, "{url}");
        let a = atts
            .iter()
            .find(|a| a["name"] == "102.gpx")
            .expect("the .gz is attached inflated");
        let (s, _, body) = c
            .raw(
                "GET",
                &format!("/api/v1/blobs/{}", a["sha256"].as_str().unwrap()),
                vec![],
                &[],
            )
            .await;
        assert_eq!(s, StatusCode::OK);
        assert!(
            String::from_utf8(body).unwrap().starts_with("<gpx>"),
            "{url}"
        );

        // The same export again: nothing new, nothing duplicated.
        let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
        let id2 = serde_json::from_slice::<Value>(&v).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut map = mapping("tv", "fv");
        // Same tiles this time (the entries are recognised by tile and activity), with the fields they were given.
        let course = created
            .iter()
            .find(|t| t["name"] == "Course à pied")
            .unwrap()["id"]
            .clone();
        let fid = |name: &str| {
            ch["tile_field"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["tile_id"] == course && f["name"] == name)
                .unwrap()["id"]
                .clone()
        };
        map["mapping"]["Course à pied"] = json!({ "tile_id": course, "fields": {
            "distance": { "id": fid("Distance") }, "duration": { "id": fid("Durée") }, "ascent": { "id": fid("Dénivelé") } } });
        let (s, _, _) = c
            .req(
                "POST",
                &format!("/api/v1/import/strava/{id2}/run"),
                Some(map),
                None,
            )
            .await;
        assert_eq!(s, StatusCode::ACCEPTED);
        let p = wait_done(&c, &id2).await;
        assert_eq!(p["state"], "done", "{url} {p}");
        assert_eq!(
            (p["added"].as_u64(), p["unchanged"].as_u64()),
            (Some(0), Some(3)),
            "{url} {p}"
        );
        assert_eq!(
            pull(&c).await["event"].as_array().unwrap().len(),
            3,
            "{url}"
        );
    }
}

#[tokio::test]
async fn refuses_what_is_not_an_export_and_other_peoples_imports() {
    let state = state_with(|_| {}).await;
    let c = login(&state).await;
    let (s, _, _) = c
        .raw("POST", "/api/v1/import/strava", b"not a zip".to_vec(), &[])
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file("hello.txt", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"hi").unwrap();
    let (s, _, _) = c
        .raw(
            "POST",
            "/api/v1/import/strava",
            zip.finish().unwrap().into_inner(),
            &[],
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(
        Client::anonymous(&state)
            .raw("POST", "/api/v1/import/strava", export(), &[])
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );

    let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
    let id = serde_json::from_slice::<Value>(&v).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let other = login(&state).await;
    assert_eq!(
        other
            .req("GET", &format!("/api/v1/import/strava/{id}"), None, None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        other
            .req(
                "POST",
                &format!("/api/v1/import/strava/{id}/run"),
                Some(json!({ "mapping": {} })),
                None
            )
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn files_that_do_not_fit_are_dropped_without_failing_the_import() {
    let state =
        state_with(|f| f.attachments.max_per_user = Some(lifelog_server::config::Size::Bytes(300)))
            .await;
    let c = login(&state).await;
    let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
    let id = serde_json::from_slice::<Value>(&v).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let m = json!({ "mapping": {
        "Course à pied": { "create": { "name": "Course", "icon": null, "group": null, "fields": ["D", "T", "E"] } },
        "Vélo": { "create": { "name": "Vélo", "icon": null, "group": null, "fields": ["D", "T", "E"] } }
    }});
    c.req(
        "POST",
        &format!("/api/v1/import/strava/{id}/run"),
        Some(m),
        None,
    )
    .await;
    let p = wait_done(&c, &id).await;
    // Entries are made whatever the space; the files that do not fit are dropped, not fatal.
    assert_eq!(
        (p["state"].as_str(), p["added"].as_u64()),
        (Some("done"), Some(3)),
        "{p}"
    );
    assert!(p["files_dropped"].as_u64().unwrap() >= 1, "{p}");
    assert_eq!(
        p["files_kept"].as_u64().unwrap() + p["files_dropped"].as_u64().unwrap(),
        3,
        "{p}"
    );
}

#[tokio::test]
async fn an_entry_put_in_the_trash_or_erased_for_good_is_not_brought_back() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let one = |c: &Client| {
            let c = Client {
                app: c.app.clone(),
                cookie: c.cookie.clone(),
            };
            async move {
                let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
                serde_json::from_slice::<Value>(&v).unwrap()["id"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let id = one(&c).await;
        let m = json!({ "mapping": { "Course à pied": { "create": { "name": "Course", "icon": null, "group": null, "fields": ["D", "T", "E"] } } }});
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id}/run"),
            Some(m),
            None,
        )
        .await;
        assert_eq!(wait_done(&c, &id).await["added"], 2, "{url}");
        let ch = pull(&c).await;
        let tid = ch["tile"][0]["id"].clone();
        let events = ch["event"].as_array().unwrap().clone();
        let mut trashed = events[0].clone();
        trashed["deleted_at"] = json!("2026-12-09T10:00:00.000Z");
        trashed["updated_at"] = json!("9999999999999-0000-dev1");
        trashed["device_id"] = json!("dev1");
        let purge = json!({ "id": events[1]["id"], "tbl": "event", "updated_at": "9999999999999-0001-dev1", "device_id": "dev1" });
        let push = json!({ "changes": { "event": [trashed], "purge": [purge] }});
        assert_eq!(
            c.req("POST", "/api/v1/changes", Some(push), None).await.0,
            StatusCode::OK,
            "{url}"
        );

        let id2 = one(&c).await;
        let m = json!({ "mapping": { "Course à pied": { "tile_id": tid, "fields": {} } }});
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id2}/run"),
            Some(m),
            None,
        )
        .await;
        let p = wait_done(&c, &id2).await;
        assert_eq!(
            (p["added"].as_u64(), p["skipped"].as_u64()),
            (Some(0), Some(2)),
            "{url} {p}"
        );
    }
}

#[tokio::test]
async fn a_second_run_is_refused_and_an_unknown_tile_fails_the_import() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let up = |c: &Client| {
            let c = Client {
                app: c.app.clone(),
                cookie: c.cookie.clone(),
            };
            async move {
                let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
                serde_json::from_slice::<Value>(&v).unwrap()["id"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let id = up(&c).await;
        let m = json!({ "mapping": { "Course à pied": { "tile_id": "nope", "fields": {} } }});
        let run = format!("/api/v1/import/strava/{id}/run");
        assert_eq!(
            c.req("POST", &run, Some(m.clone()), None).await.0,
            StatusCode::ACCEPTED,
            "{url}"
        );
        assert_eq!(
            c.req("POST", &run, Some(m), None).await.0,
            StatusCode::CONFLICT,
            "{url}"
        );
        let p = wait_done(&c, &id).await;
        assert_eq!(p["state"], "failed", "{url} {p}");
        assert!(
            pull(&c).await["event"]
                .as_array()
                .is_none_or(|e| e.is_empty()),
            "{url}"
        );
    }
}

#[tokio::test]
async fn an_import_stops_when_its_tile_goes_meanwhile() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        // More activities than one batch.
        let mut rows =
            "Activity ID,Activity Date,Activity Name,Activity Type,,,,,,,,,Filename\n".to_string();
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opt = zip::write::SimpleFileOptions::default();
        for i in 1..=15u32 {
            rows +=
                &format!("{i},\"Dec {i}, 2026, 8:00:00 AM\",Run,Run,,,,,,,,,activities/{i}.gpx\n");
            zip.start_file(format!("activities/{i}.gpx"), opt).unwrap();
            zip.write_all(gpx("Run", 48.0, i).as_bytes()).unwrap();
        }
        zip.start_file("activities.csv", opt).unwrap();
        zip.write_all(rows.as_bytes()).unwrap();
        let body = zip.finish().unwrap().into_inner();
        let (_, _, v) = c.raw("POST", "/api/v1/import/strava", body, &[]).await;
        let v: Value = serde_json::from_slice(&v).unwrap();
        let id = v["id"].as_str().unwrap().to_string();
        let push = json!({ "changes": { "tile": [tile("r", "Runs", "1795600000000-0000-dev1")] } });
        c.req("POST", "/api/v1/changes", Some(push), None).await;
        trash_tile_at_first_event(&state, &url, "r").await;
        let m = json!({ "mapping": { "Run": { "tile_id": "r", "fields": {} } } });
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id}/run"),
            Some(m),
            None,
        )
        .await;
        let p = wait_done(&c, &id).await;
        assert_eq!(
            (&p["state"], &p["added"]),
            (&json!("failed"), &json!(10)),
            "{url} {p}"
        );
        assert!(
            p["error"].as_str().unwrap().contains("import.tile_gone"),
            "{url} {p}"
        );
    }
}

#[tokio::test]
async fn names_leaving_the_zip_are_just_missing_files() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let header = "ID,Date,Nom,Type,Description,Temps,Distance,a,b,c,d,e,Fichier";
        let row = r#"1,"1 déc. 2026, 08:00:00",Evil,Run,"",1,1,,,,,,../../etc/passwd"#;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("activities.csv", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(format!("{header}\n{row}\n").as_bytes())
            .unwrap();
        let body = zip.finish().unwrap().into_inner();
        let (s, _, v) = c.raw("POST", "/api/v1/import/strava", body, &[]).await;
        assert!(s.is_success(), "{url}");
        let id = serde_json::from_slice::<Value>(&v).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let m = json!({ "mapping": { "Run": { "create": { "name": "Run", "icon": null, "group": null, "fields": ["D", "T", "E"] } } }});
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id}/run"),
            Some(m),
            None,
        )
        .await;
        let p = wait_done(&c, &id).await;
        assert_eq!(
            (p["state"].as_str(), p["added"].as_u64()),
            (Some("done"), Some(0)),
            "{url} {p}"
        );
    }
}

#[tokio::test]
async fn an_apple_health_entry_for_the_same_outing_is_merged_into_the_strava_one() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let send = |c: &Client| {
            let c = Client {
                app: c.app.clone(),
                cookie: c.cookie.clone(),
            };
            async move {
                let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
                serde_json::from_slice::<Value>(&v).unwrap()["id"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let id = send(&c).await;
        let m = json!({ "mapping": { "Course à pied": { "create": { "name": "Course", "icon": null, "group": null, "fields": ["D", "T", "E"] } } }});
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id}/run"),
            Some(m),
            None,
        )
        .await;
        wait_done(&c, &id).await;
        let ch = pull(&c).await;
        let tid = ch["tile"][0]["id"].as_str().unwrap().to_string();
        let kcal = "00000000-0000-0000-0000-00000000kcal";
        let strava = ch["event"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["note"] == "Course, le matin")
            .unwrap()
            .clone();
        // Apple Health knew the same outing, with the energy.
        let health = json!({
            "id": "11111111-1111-1111-1111-111111111111", "tile_id": tid,
            "occurred_at": strava["occurred_at"], "tz_offset": 0, "measures": format!("{{\"{kcal}\":500}}"),
            "note": null, "ended_at": null, "source": "{\"health\":\"w1\",\"h\":\"\"}",
            "created_at": "2026-12-01T09:00:00.000Z", "updated_at": "9999999999999-0000-dev1", "deleted_at": null, "device_id": "dev1"
        });
        // The device's clock is far ahead of the server's.
        let file = json!({
            "id": "22222222-2222-2222-2222-222222222222", "event_id": "11111111-1111-1111-1111-111111111111",
            "kind": "trace", "name": "w1.gpx", "mime": "application/gpx+xml", "size": 10, "sha256": "a".repeat(64), "thumb": null,
            "created_at": "2026-12-01T09:00:00.000Z", "updated_at": "9999999999999-0000-dev1", "device_id": "dev1"
        });
        assert_eq!(
            c.req(
                "POST",
                "/api/v1/changes",
                Some(json!({ "changes": { "event": [health], "attachment": [file] }})),
                None
            )
            .await
            .0,
            StatusCode::OK,
            "{url}"
        );
        // The next import (nothing new in it) brings the two together.
        let id2 = send(&c).await;
        let m = json!({ "mapping": { "Course à pied": { "tile_id": tid, "fields": {} } }});
        c.req(
            "POST",
            &format!("/api/v1/import/strava/{id2}/run"),
            Some(m),
            None,
        )
        .await;
        assert_eq!(wait_done(&c, &id2).await["state"], "done", "{url}");
        let ch = pull(&c).await;
        let events = ch["event"].as_array().unwrap();
        let find = |id: &str| events.iter().rev().find(|e| e["id"] == id).unwrap().clone();
        // The Apple Health entry stays, as the same fact as the Strava one (not trashed).
        let linked = find("11111111-1111-1111-1111-111111111111");
        assert!(linked["deleted_at"].is_null(), "{url}");
        assert_eq!(linked["same_as"], strava["id"], "{url}");
        assert_eq!(
            linked["measures"].as_str().unwrap(),
            format!("{{\"{kcal}\":500}}"),
            "{url}"
        );
        let kept = find(strava["id"].as_str().unwrap());
        let moved = ch["attachment"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .find(|a| a["id"] == "22222222-2222-2222-2222-222222222222")
            .unwrap();
        assert_eq!(moved["event_id"], kept["id"], "{url}");
        assert!(kept["deleted_at"].is_null(), "{url}");
        assert!(kept["same_as"].is_null(), "{url}");
        assert!(
            kept["source"]
                .as_str()
                .unwrap()
                .contains("\"also\":[\"health\"]"),
            "{url} {kept}"
        );
    }
}

#[tokio::test]
async fn activities_that_followed_a_merged_tile_are_not_imported_twice() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let data = json!({ "changes": {
            "tile": [
                tile("old", "Vélo", "1795600000000-0000-dev1"),
                tile("new", "Sorties", "1795600000000-0000-dev1"),
            ],
            "tile_field": [
                field("fo", "old", "Distance", "km"),
                field("fn", "new", "Distance", "km"),
            ],
        }});
        c.req("POST", "/api/v1/changes", Some(data), None).await;
        let import = |tile: &'static str, field: &'static str| {
            let c = &c;
            async move {
                let (_, _, v) = c.raw("POST", "/api/v1/import/strava", export(), &[]).await;
                let v: Value = serde_json::from_slice(&v).unwrap();
                let id = v["id"].as_str().unwrap().to_string();
                let body = json!({ "keep_files": true, "mapping": {
                    "Vélo": { "tile_id": tile, "fields": { "distance": { "id": field, "factor": 1.0 } } }
                } });
                let run = format!("/api/v1/import/strava/{id}/run");
                c.req("POST", &run, Some(body), None).await;
                wait_done(c, &id).await
            }
        };
        assert_eq!(import("old", "fo").await["added"], 1, "{url}");

        // The app moves the event with its id, its measures renamed.
        let mut e = pull(&c).await["event"][0].clone();
        let id = e["id"].clone();
        e["tile_id"] = json!("new");
        e["measures"] = json!(e["measures"].as_str().unwrap().replace("fo", "fn"));
        e["note"] = json!("My own words");
        e["updated_at"] = json!("9000000000000-0000-dev1");
        let push = json!({ "changes": { "event": [e] } });
        c.req("POST", "/api/v1/changes", Some(push), None).await;

        let p = import("new", "fn").await;
        assert_eq!(
            (&p["added"], &p["unchanged"]),
            (&json!(0), &json!(1)),
            "{url} {p}"
        );
        let ch = pull(&c).await;
        let events = ch["event"].as_array().unwrap();
        assert_eq!((events.len(), &events[0]["id"]), (1, &id), "{url}");
        assert_eq!(events[0]["note"], "My own words", "{url}");
        assert_eq!(ch["attachment"].as_array().unwrap().len(), 1, "{url}");
    }
}

#[tokio::test]
async fn importing_again_with_other_values_keeps_what_the_person_changed() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let h = "1795600000000-0000-dev1";
        let data = json!({ "changes": {
            "tile": [tile("runs", "Courses", h)],
            "tile_field": [
                field("d", "runs", "Distance", "km"),
                field("t", "runs", "Durée", "min"),
                field("mood", "runs", "Forme", "★"),
            ],
        }});
        c.req("POST", "/api/v1/changes", Some(data), None).await;
        // The field of the distance changes its unit between the imports: every value is another one.
        let import = |factor: f64| {
            let c = &c;
            async move {
                let run = json!({ "keep_files": true, "mapping": {
                    "Course à pied": { "tile_id": "runs", "fields": {
                        "distance": { "id": "d", "factor": factor },
                        "duration": { "id": "t", "factor": 1.0 },
                    } }
                } });
                contract::import(c, "strava", export(), run).await;
                let mut events = pull(c).await["event"].as_array().unwrap().clone();
                events.sort_by_key(|e| e["occurred_at"].to_string());
                events
            }
        };
        let measures =
            |e: &Value| -> Value { serde_json::from_str(e["measures"].as_str().unwrap()).unwrap() };
        let mut events = import(1.0).await;
        assert_eq!(events.len(), 2, "{url}");
        let first = measures(&events[0]);
        // One has a note, a duration typed over, a value of its own and another date; the other
        // lost its duration.
        events[0]["note"] = json!("My own words");
        events[0]["occurred_at"] = json!("2026-11-30T08:00:00.000Z");
        events[0]["measures"] = json!(json!({ "d": first["d"], "t": 99, "mood": 4 }).to_string());
        events[1]["measures"] = json!(json!({ "d": first["d"] }).to_string());
        // A device writes after the server, with a clock a little ahead.
        let now = chrono::Utc::now().timestamp_millis() + 20_000;
        for e in &mut events {
            e["updated_at"] = json!(format!("{now:013}-0000-dev1"));
        }
        let push = json!({ "changes": { "event": events } });
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");

        // Twice: what was kept the first time is still the person's the second time.
        for factor in [1000.0, 100.0] {
            let after = import(factor).await;
            let d = json!(first["d"].as_f64().unwrap() * factor);
            let d =
                |e: &Value| (measures(e)["d"].as_f64().unwrap() - d.as_f64().unwrap()).abs() < 1e-6;
            assert!(d(&after[0]) && d(&after[1]), "{url} {after:?}");
            assert_eq!(after[0]["note"], "My own words", "{url}");
            assert_eq!(after[0]["occurred_at"], "2026-11-30T08:00:00.000Z", "{url}");
            assert_eq!(measures(&after[0])["t"], 99, "{url}");
            assert_eq!(measures(&after[0])["mood"], 4, "{url}");
            assert_eq!(measures(&after[1]).get("t"), None, "{url}");
            assert_eq!(after[1]["note"], "Footing", "{url}");
        }
    }
}

#[tokio::test]
async fn importing_again_follows_the_mapping_for_what_nobody_changed() {
    for (url, state) in backends().await {
        let c = login(&state).await;
        let h = "1795600000000-0000-dev1";
        let mut runs = tile("runs", "Courses", h);
        runs["span"] = json!(1);
        let data = json!({ "changes": {
            "tile": [runs],
            "tile_field": [field("d", "runs", "Distance", "km"), field("d2", "runs", "Longueur", "km")],
        }});
        c.req("POST", "/api/v1/changes", Some(data), None).await;
        let import = |field: &'static str| {
            let c = &c;
            async move {
                let run = json!({ "keep_files": true, "mapping": { "Course à pied": {
                    "tile_id": "runs", "span": true, "fields": { "distance": { "id": field, "factor": 1.0 } }
                } } });
                contract::import(c, "strava", export(), run).await;
                let all = pull(c).await;
                let mut events = all["event"].as_array().unwrap().clone();
                events.sort_by_key(|e| e["id"].to_string());
                (events, all["attachment"].as_array().unwrap().clone())
            }
        };
        let (mut events, mut files) = import("d").await;
        let ends: Vec<Value> = events.iter().map(|e| e["ended_at"].clone()).collect();
        assert!(ends.iter().all(Value::is_string), "{url} {events:?}");
        // One was moved and has no end any more; it was also brought together with the other one,
        // which took its file.
        let stamp = format!(
            "{:013}-0000-dev1",
            chrono::Utc::now().timestamp_millis() + 20_000
        );
        let kept = events[1]["id"].clone();
        events[0]["occurred_at"] = json!("2026-12-20T08:00:00.000Z");
        events[0]["ended_at"] = Value::Null;
        events[0]["same_as"] = kept.clone();
        events[0]["updated_at"] = json!(stamp);
        for f in &mut files {
            f["event_id"] = kept.clone();
            f["updated_at"] = json!(stamp);
        }
        let push = json!({ "changes": { "event": [events[0]], "attachment": files } });
        let (s, v, _) = c.req("POST", "/api/v1/changes", Some(push), None).await;
        assert_eq!(s, StatusCode::OK, "{url} {v}");

        let (after, files) = import("d2").await;
        assert_eq!(after[0]["ended_at"], Value::Null, "{url}");
        assert_eq!(after[0]["same_as"], kept, "{url}");
        assert_eq!(after[1]["ended_at"], ends[1], "{url}");
        for e in &after {
            let m: Value = serde_json::from_str(e["measures"].as_str().unwrap()).unwrap();
            assert_eq!(m, json!({ "d2": 0.33 }), "{url}");
        }
        assert_eq!(files.len(), 2, "{url}");
        assert!(
            files.iter().all(|f| f["event_id"] == kept),
            "{url} {files:?}"
        );
    }
}

/// The export for the rules every connector follows (`common/contract.rs`).
struct Contract(More);

impl Subject for Contract {
    const ID: &'static str = "strava";
    const UNIT: &'static str = "km";

    async fn start() -> (Self, Client) {
        let c = login(&state_with(|_| {}).await).await;
        (Contract(More::default()), c)
    }
    async fn read(&self, c: &Client, tile: &str) {
        let field = json!({ "id": contract::field_of(tile), "factor": 1.0 });
        let run = json!({ "keep_files": true, "mapping": {
            "Vélo": { "tile_id": tile, "fields": { "distance": field } }
        } });
        contract::import(c, Self::ID, export_with(self.0.is_on()), run).await;
    }
    async fn read_again(&self, c: &Client, tile: &str) {
        self.read(c, tile).await;
    }
    fn one_more(&self) {
        self.0.on();
    }
}

contract!(Contract);
