//! The connector manifests and the id fixtures shared with the app (`app/src/lib/connectors/`):
//! the server must name an entry exactly as the manifest says and as the app does.

use lifelog_server::{calendar, dedupe, forges, health, lichess, name_uuid, strava};
use serde_json::Value;
use std::path::PathBuf;

// Read from the repository checkout: the Nix package does not run tests (`doCheck = false`).
fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../app/src/lib/connectors")
}

fn json(path: &str) -> Value {
    let text = std::fs::read_to_string(dir().join(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn manifests() -> Vec<Value> {
    let mut out = Vec::new();
    for f in std::fs::read_dir(dir().join("manifests")).unwrap() {
        let p = f.unwrap().path();
        if p.extension().is_some_and(|e| e == "json") {
            out.push(json(&format!(
                "manifests/{}",
                p.file_name().unwrap().to_str().unwrap()
            )));
        }
    }
    out.sort_by_key(|m| m["id"].as_str().unwrap().to_string());
    out
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str()
        .unwrap_or_else(|| panic!("{k} missing in {v}"))
}

/// The id as the server computes it.
fn server_id(connector: &str, a: &Value) -> Option<String> {
    let epoch = a["epoch"].as_i64().unwrap_or(0);
    Some(match connector {
        "calendar" => calendar::event_id_at(
            s(a, "tracker"),
            s(a, "uid"),
            a["recurrence"].as_str(),
            epoch,
        ),
        "forge" => forges::event_id_at(s(a, "tracker"), s(a, "sha"), epoch),
        "health" => health::job::event_id(s(a, "tracker"), s(a, "uid")),
        "lichess" => lichess::event_id(s(a, "tracker"), s(a, "kind"), s(a, "uid")),
        "strava" => strava::event_id(s(a, "tracker"), s(a, "uid")),
        // GPX/TCX/FIT files are read in the app only.
        _ => return None,
    })
}

#[test]
fn every_manifest_is_complete() {
    let all = manifests();
    let ids: Vec<&str> = all.iter().map(|m| s(m, "id")).collect();
    assert_eq!(
        ids,
        ["calendar", "forge", "health", "lichess", "strava", "trace"]
    );
    for m in &all {
        let id = s(m, "id");
        assert!(!s(m, "icon").is_empty(), "{id}");
        assert!(m["auth"].as_array().is_some_and(|a| !a.is_empty()), "{id}");
        assert!(
            matches!(s(m, "mode"), "append" | "reconcile" | "import"),
            "{id}"
        );
        assert!(!s(&m["ids"], "namespace").is_empty(), "{id}");
        assert!(!s(&m["source"], "key").is_empty(), "{id}");
        for k in m["kinds"].as_array().unwrap() {
            let k = k.as_str().unwrap();
            assert!(m[k].is_object(), "{id} says it is {k} but not where");
        }
    }
}

#[test]
fn schedules_match_the_code() {
    for m in manifests() {
        let id = s(&m, "id").to_string();
        let minutes = m["schedule"]["interval_min"].as_u64();
        let code = match id.as_str() {
            "calendar" => Some(calendar::INTERVAL),
            "forge" => Some(forges::INTERVAL),
            "lichess" => Some(lichess::INTERVAL),
            _ => None,
        };
        assert_eq!(minutes.map(|n| n * 60), code.map(|d| d.as_secs()), "{id}");
    }
}

#[test]
fn the_server_names_entries_like_the_fixtures() {
    let fixtures = json("fixtures/ids.json");
    let mut checked = 0;
    for c in fixtures["cases"].as_array().unwrap() {
        let connector = s(c, "connector");
        let Some(id) = server_id(connector, &c["args"]) else {
            continue;
        };
        assert_eq!(id, s(c, "expected"), "{connector}: {}", s(c, "name"));
        checked += 1;
    }
    assert!(checked >= 8, "only {checked} cases ran");
}

#[test]
fn the_recipe_in_the_manifest_gives_the_fixtures() {
    let fixtures = json("fixtures/ids.json");
    for m in manifests() {
        let ids = &m["ids"];
        for c in fixtures["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["connector"] == m["id"])
        {
            let a = &c["args"];
            let mut parts: Vec<String> = ids["parts"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| {
                    let v = a[p.as_str().unwrap()].as_str().unwrap_or("").to_string();
                    match (p.as_str().unwrap(), ids["uid_prefix"].as_str()) {
                        ("uid", Some(prefix)) => format!("{prefix}{v}"),
                        ("sha", _) => v.to_lowercase(),
                        _ => v,
                    }
                })
                .collect();
            if let Some(e) = a["epoch"].as_i64().filter(|e| *e > 0) {
                parts.last_mut().unwrap().push_str(&format!("\n{e}"));
            }
            let name = format!("{}\n{}", s(ids, "namespace"), parts.join("\n"));
            assert_eq!(
                name_uuid(&name),
                s(c, "expected"),
                "{}: {}",
                s(&m, "id"),
                s(c, "name")
            );
        }
    }
}

#[test]
fn overlaps_match_the_code() {
    let all = manifests();
    let overlap =
        |id: &str| all.iter().find(|m| m["id"] == id).unwrap()["schedule"]["overlap"].clone();
    assert_eq!(overlap("forge"), format!("{}d", forges::OVERLAP.num_days()));
    assert_eq!(
        overlap("lichess"),
        format!("{}d", lichess::OVERLAP_MS / 86_400_000)
    );
}

#[test]
fn source_shapes_and_dedupe_ranks_match_the_code() {
    let fixtures = json("fixtures/ids.json");
    let all = manifests();
    for sample in fixtures["sources"].as_array().unwrap() {
        let connector = s(sample, "connector");
        let manifest = all.iter().find(|m| m["id"] == connector).unwrap();
        let kind = dedupe::kind_of(Some(&sample["source"].to_string()));
        // Every sample source is recognised as its own connector, and only that one.
        let (id, _) = lifelog_server::manifest::connector_of(Some(&sample["source"].to_string()))
            .unwrap_or_else(|| panic!("{connector} is not recognised"));
        assert_eq!(id, connector, "{sample}");
        match manifest["dedupe"].as_object() {
            Some(d) => {
                let kind = kind.unwrap_or_else(|| panic!("{connector} is not a dedupe kind"));
                assert_eq!(kind.group, d["group"].as_str().unwrap(), "{connector}");
                assert_eq!(
                    u64::from(kind.rank),
                    d["rank"].as_u64().unwrap(),
                    "{connector}"
                );
            }
            None => assert!(kind.is_none(), "{connector} should not be deduplicated"),
        }
    }
}

/// The copies the server embeds (the Nix build only sees `server/`) are the app's manifests.
#[test]
fn the_embedded_manifests_are_the_apps() {
    let mut n = 0;
    for f in std::fs::read_dir(dir().join("manifests")).unwrap() {
        let path = f.unwrap().path();
        let name = path.file_name().unwrap().to_owned();
        let copy = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src/manifests")
            .join(&name);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            std::fs::read_to_string(&copy)
                .unwrap_or_else(|_| panic!("{name:?} is not copied to server/src/manifests")),
            "{name:?} differs: copy app/src/lib/connectors/manifests/* to server/src/manifests/"
        );
        n += 1;
    }
    assert_eq!(n, lifelog_server::manifest::all().len());
}

/// The order that settles an ambiguous source is the app's.
#[test]
fn the_priority_is_the_apps() {
    let ts = std::fs::read_to_string(dir().join("manifest.ts")).unwrap();
    let line = ts
        .lines()
        .find(|l| l.contains("export const PRIORITY"))
        .expect("PRIORITY in manifest.ts");
    let ids: Vec<&str> = line.split('\'').skip(1).step_by(2).collect();
    assert_eq!(ids, lifelog_server::manifest::PRIORITY);
}
