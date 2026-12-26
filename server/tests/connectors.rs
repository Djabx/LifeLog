//! The connector manifests and the id fixtures shared with the app (`connectors/<id>/`, at the root of the repository):
//! the server must name an entry exactly as the manifest says and as the app does.

use lifelog_server::{calendar, dedupe, forge, health, lichess, name_uuid, strava};
use serde_json::Value;
use std::path::PathBuf;

// Read from the repository checkout: the Nix package does not run tests (`doCheck = false`).
fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../connectors")
}

fn json(path: &str) -> Value {
    let text = std::fs::read_to_string(dir().join(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn manifests() -> Vec<Value> {
    let mut out = Vec::new();
    for f in std::fs::read_dir(dir()).unwrap() {
        let p = f.unwrap().path();
        if p.join("manifest.json").is_file() {
            out.push(json(&format!(
                "{}/manifest.json",
                p.file_name().unwrap().to_str().unwrap()
            )));
        }
    }
    out.sort_by_key(|m| m["id"].as_str().unwrap().to_string());
    out
}

/// The fixtures of every connector (`<id>/fixtures.json`), as `{cases, sources}` with the connector added.
fn fixtures() -> Value {
    let (mut cases, mut sources) = (Vec::new(), Vec::new());
    for m in manifests() {
        let id = m["id"].as_str().unwrap();
        let path = format!("{id}/fixtures.json");
        if !dir().join(&path).is_file() {
            continue;
        }
        let own = json(&path);
        for (list, into) in [("cases", &mut cases), ("sources", &mut sources)] {
            for c in own[list].as_array().unwrap() {
                let mut c = c.clone();
                c["connector"] = id.into();
                into.push(c);
            }
        }
    }
    serde_json::json!({"cases": cases, "sources": sources})
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str()
        .unwrap_or_else(|| panic!("{k} missing in {v}"))
}

/// The id as the server computes it.
fn server_id(connector: &str, a: &Value) -> Option<String> {
    let epoch = a["epoch"].as_i64().unwrap_or(0);
    Some(match connector {
        "calendar" => {
            calendar::event_id_at(s(a, "tile"), s(a, "uid"), a["recurrence"].as_str(), epoch)
        }
        "forge" => forge::event_id_at(s(a, "tile"), s(a, "sha"), epoch),
        "garmin" => lifelog_server::garmin::event_id(s(a, "tile"), s(a, "uid")),
        "health" => health::job::event_id(s(a, "tile"), s(a, "uid")),
        "lichess" => lichess::event_id(s(a, "tile"), s(a, "kind"), s(a, "uid")),
        "strava" => strava::event_id(s(a, "tile"), s(a, "uid")),
        "steam" => lifelog_server::steam::event_id(s(a, "tile"), s(a, "kind"), s(a, "uid")),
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
        ["calendar", "forge", "garmin", "health", "lichess", "steam", "strava", "trace"]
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
            "forge" => Some(forge::INTERVAL),
            // Served by the generic accounts: the manifest is the only place.
            "steam" | "lichess" | "garmin" => Some(lifelog_server::manifest::interval(&id)),
            _ => None,
        };
        assert_eq!(minutes.map(|n| n * 60), code.map(|d| d.as_secs()), "{id}");
    }
}

#[test]
fn the_server_names_entries_like_the_fixtures() {
    let fixtures = fixtures();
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
    let fixtures = fixtures();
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
    assert_eq!(overlap("forge"), format!("{}d", forge::OVERLAP.num_days()));
    assert_eq!(
        overlap("lichess"),
        format!("{}d", lichess::OVERLAP_MS / 86_400_000)
    );
}

#[test]
fn source_shapes_and_dedupe_ranks_match_the_code() {
    let fixtures = fixtures();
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

/// The server embeds every manifest of the shared directory (build.rs finds them).
#[test]
fn every_manifest_is_embedded() {
    assert_eq!(manifests().len(), lifelog_server::manifest::all().len());
}

/// Cargo cannot find test targets outside `tests/`: each connector's server tests need their
/// `[[test]]` entry, and this says which one is missing.
#[test]
fn every_connector_test_has_its_test_target() {
    let cargo =
        std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
            .unwrap();
    for e in std::fs::read_dir(dir()).unwrap().flatten() {
        let id = e.file_name().to_string_lossy().into_owned();
        if !e.path().join(format!("server/tests/{id}.rs")).is_file() {
            continue;
        }
        let entry = format!(
            "[[test]]\nname = \"{id}\"\npath = \"../connectors/{id}/server/tests/{id}.rs\""
        );
        assert!(cargo.contains(&entry), "add to server/Cargo.toml:\n{entry}");
    }
}

/// ADR 0065: every connector that the server reads or imports follows the common rules
/// (`tests/common/contract.rs`).
#[test]
fn every_connector_follows_the_common_rules() {
    for m in manifests() {
        let id = s(&m, "id");
        let on_server = ["live", "import"].iter().any(|k| m[k]["server"] == true);
        if !on_server {
            continue;
        }
        let path = dir().join(format!("{id}/server/tests/{id}.rs"));
        let tests = std::fs::read_to_string(&path).unwrap_or_default();
        // One that reads accounts also follows the rules about changes during a reading.
        let live = m["live"]["server"] == true;
        assert!(
            tests
                .lines()
                .any(|l| l.starts_with("contract!(") && (!live || l.ends_with(", live);"))),
            "connector {id}: implement `Subject` and call `contract!` ({}) in {}",
            if live {
                "with `Live`, `live`"
            } else {
                "without `live`"
            },
            path.display()
        );
    }
}

/// The core does not name a connector: no connector id as a string in `server/src` (outside the
/// test modules at the end of each file); what depends on a connector comes from its manifest.
#[test]
fn the_core_does_not_name_a_connector() {
    fn walk(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }
    let ids: Vec<String> = manifests().iter().map(|m| s(m, "id").to_string()).collect();
    let mut files = Vec::new();
    walk(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    // Known exceptions, to be removed (audit finding ARCH-11): the list may only shrink.
    // Not the connector: `trace` is also the kind of an attached file (as in the app's own test).
    let allowed: &[&str] = &["traces.rs:trace"];
    // Same: what the scan below finds and has not been moved yet.
    let allowed_shapes: &[&str] = &[];
    let mut found = Vec::new();
    for f in files {
        let text = std::fs::read_to_string(&f).unwrap();
        let code = text.split("#[cfg(test)]").next().unwrap();
        for id in &ids {
            let quoted = format!("\"{id}\"");
            let key = format!("{}:{id}", f.file_name().unwrap().to_string_lossy());
            if code.contains(&quoted) && !allowed.contains(&key.as_str()) {
                found.push(key.clone());
            }
            // Also a coded string (`"steam.private"`) or a name (`steam_api`) that belongs to a connector (ADR 0045).
            for (shape, what) in [(format!("\"{id}."), "code"), (format!("{id}_"), "name")] {
                let key = format!("{key} {what}");
                if code.contains(&shape) && !allowed_shapes.contains(&key.as_str()) {
                    found.push(key);
                }
            }
        }
    }
    assert!(
        found.is_empty(),
        "a connector is named in the core (ADR 0006): {found:?}"
    );
}

/// ADR 0043: a list the reader reports (`accounts::report("key", …)`) and a `diagnostics` entry of
/// its manifest are the same set. The panel shows only what the manifest declares, so a typo or a
/// renamed key would make a list vanish without any error.
#[test]
fn every_reported_list_is_in_the_manifest() {
    fn sources(dir: &std::path::Path, out: &mut String) {
        // A connector with no server code (an app-only import) reports nothing.
        let Ok(files) = std::fs::read_dir(dir) else {
            return;
        };
        for f in files {
            let p = f.unwrap().path();
            if p.is_dir() {
                // The tests of a connector report nothing of their own.
                if p.file_name().is_some_and(|n| n != "tests") {
                    sources(&p, out);
                }
            } else if p.extension().is_some_and(|e| e == "rs") {
                let code = std::fs::read_to_string(&p).unwrap();
                out.push_str(code.split("\n#[cfg(test)]").next().unwrap());
            }
        }
    }
    let reported = |code: &str| -> std::collections::BTreeSet<String> {
        let mut keys = std::collections::BTreeSet::new();
        for part in code.split("accounts::report(").skip(1) {
            let rest = part.trim_start();
            let Some(rest) = rest.strip_prefix('"') else {
                panic!(
                    "accounts::report must be given its key as a literal: {}",
                    &rest[..rest.len().min(40)]
                );
            };
            keys.insert(rest.split('"').next().unwrap().to_string());
        }
        keys
    };
    for m in manifests() {
        let id = m["id"].as_str().unwrap();
        let declared: std::collections::BTreeSet<String> = m["diagnostics"]
            .as_array()
            .map(|a| a.iter().map(|d| s(d, "key").to_string()).collect())
            .unwrap_or_default();
        let mut code = String::new();
        sources(&dir().join(id).join("server"), &mut code);
        assert_eq!(
            reported(&code),
            declared,
            "connector {id}: reported lists and manifest `diagnostics` differ"
        );
    }
    // The scan itself: a key on the next line counts, a non-literal key is refused.
    assert_eq!(
        reported("crate::accounts::report(\n    \"a\",\n  x); accounts::report(\"b\", y)"),
        ["a".to_string(), "b".to_string()].into()
    );
}

/// ADR 0045: a connector's own settings sit under `[connectors.<id>]`, not among the core's keys.
#[test]
fn a_connector_reads_its_settings_from_its_own_table() {
    let file: lifelog_server::config::FileConfig =
        toml::from_str("[connectors.steam]\napi = \"https://mirror.example\"\n").unwrap();
    let config = lifelog_server::config::Config::from_parts(file).unwrap();
    assert_eq!(
        config.connector_setting("steam", "api"),
        Some("https://mirror.example")
    );
    assert_eq!(config.connector_setting("steam", "other"), None);
    assert_eq!(config.connector_setting("forge", "api"), None);
}
