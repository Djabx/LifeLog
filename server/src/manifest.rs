//! What the server needs to know of the connector manifests (`connectors/manifests`):
//! how to tell which connector an entry's `source` comes from, and how connectors are
//! deduplicated. The files are the ones in `connectors/manifests` (`server/src/manifests` is a
//! link to that shared directory, which the app reads too).

use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// The rule that tells a connector's `source` shape, same as `Match` in `manifest.ts`.
#[derive(Debug, Default, Deserialize)]
pub struct Match {
    #[serde(default)]
    has: Vec<String>,
    #[serde(default)]
    any: Option<Vec<String>>,
    #[serde(default)]
    absent: Vec<String>,
    #[serde(default, rename = "in")]
    one_of: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    equals: BTreeMap<String, String>,
    #[serde(default)]
    differs: BTreeMap<String, String>,
}

impl Match {
    /// Whether the JSON of an `event.source` matches. A key counts when it holds text.
    pub fn matches(&self, source: &Map<String, Value>) -> bool {
        let text = |k: &str| source.get(k).and_then(Value::as_str);
        self.has.iter().all(|k| text(k).is_some())
            && self
                .any
                .as_ref()
                .is_none_or(|any| any.iter().any(|k| text(k).is_some()))
            && self.absent.iter().all(|k| text(k).is_none())
            && self
                .one_of
                .iter()
                .all(|(k, v)| text(k).is_some_and(|t| v.iter().any(|x| x == t)))
            && self.equals.iter().all(|(k, v)| text(k) == Some(v.as_str()))
            && self
                .differs
                .iter()
                .all(|(k, v)| text(k) != Some(v.as_str()))
    }
}

#[derive(Debug, Deserialize)]
struct Source {
    #[serde(rename = "match")]
    rule: Match,
}

/// Entries of the same group are the same thing seen by several connectors; the higher rank
/// keeps the entry.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
pub struct Dedupe {
    pub group: &'static str,
    pub rank: u8,
}

/// A field of a manifest `settings` form: all the server needs of it is its key, its type and its start value.
#[derive(Debug, Deserialize)]
struct Field {
    key: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    default: Value,
}

#[derive(Debug, Default, Deserialize)]
struct Settings {
    #[serde(default)]
    fields: Vec<Field>,
}

#[derive(Debug, Deserialize)]
pub struct Manifest {
    pub id: &'static str,
    source: Source,
    dedupe: Option<Dedupe>,
    #[serde(default)]
    settings: Settings,
}

/// The settings a user sent for a connector's things, checked against the `settings` of its manifest:
/// only the fields it declares are kept, with the right type (text is trimmed and an empty one
/// is left out), and what is missing takes the manifest's default. Not valid: says which field.
pub fn clean_settings(connector: &str, input: &Value) -> Result<Map<String, Value>, String> {
    let m = all()
        .iter()
        .find(|m| m.id == connector)
        .ok_or_else(|| format!("unknown connector {connector}"))?;
    let given = match input {
        Value::Object(o) => o.clone(),
        Value::Null => Map::new(),
        _ => return Err("settings must be an object".into()),
    };
    let mut out = Map::new();
    for f in &m.settings.fields {
        let v = given
            .get(&f.key)
            .filter(|v| !v.is_null())
            .unwrap_or(&f.default);
        match (f.kind.as_str(), v) {
            ("checkbox", Value::Bool(_)) => {
                out.insert(f.key.clone(), v.clone());
            }
            ("checkbox", Value::Null) => {
                out.insert(f.key.clone(), Value::Bool(false));
            }
            ("text" | "secret" | "choice", Value::String(s)) => {
                let s = s.trim();
                if !s.is_empty() {
                    out.insert(f.key.clone(), Value::String(s.chars().take(500).collect()));
                }
            }
            (_, Value::Null) => {}
            (kind, _) => return Err(format!("setting {} must be a {kind} value", f.key)),
        }
    }
    Ok(out)
}

const FILES: [&str; 6] = [
    include_str!("manifests/calendar.json"),
    include_str!("manifests/forge.json"),
    include_str!("manifests/health.json"),
    include_str!("manifests/lichess.json"),
    include_str!("manifests/strava.json"),
    include_str!("manifests/trace.json"),
];

/// Which connector wins when a source matches several (a malformed one): the same order as
/// `PRIORITY` in `manifest.ts` (a test keeps them equal).
pub const PRIORITY: [&str; 6] = ["forge", "health", "strava", "trace", "lichess", "calendar"];

/// Every connector, best first (see [`PRIORITY`]).
pub fn all() -> &'static [Manifest] {
    static ALL: OnceLock<Vec<Manifest>> = OnceLock::new();
    ALL.get_or_init(|| {
        let mut all: Vec<Manifest> = FILES
            .iter()
            .map(|f| serde_json::from_str(f).expect("manifest"))
            .collect();
        all.sort_by_key(|m| {
            PRIORITY
                .iter()
                .position(|p| *p == m.id)
                .expect("a known connector")
        });
        all
    })
}

/// The connector an entry's `source` comes from (the first that matches: a well-formed source
/// matches exactly one), with its dedupe rule if it has one.
pub fn connector_of(source: Option<&str>) -> Option<(&'static str, Option<Dedupe>)> {
    let Value::Object(s) = serde_json::from_str(source?).ok()? else {
        return None;
    };
    all()
        .iter()
        .find(|m| m.source.rule.matches(&s))
        .map(|m| (m.id, m.dedupe))
}

/// The same, for the connectors that are deduplicated.
pub fn dedupe_of(source: Option<&str>) -> Option<(&'static str, Dedupe)> {
    let (id, d) = connector_of(source)?;
    Some((id, d?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rule(v: Value) -> Match {
        serde_json::from_value(v).unwrap()
    }
    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn rules_read_text_values_only() {
        let r = rule(json!({"has": ["a"], "any": ["b", "c"], "absent": ["d"],
            "in": {"e": ["x", "y"]}, "equals": {"f": "1"}, "differs": {"g": "2"}}));
        let ok = obj(json!({"a": "t", "c": "t", "e": "y", "f": "1"}));
        assert!(r.matches(&ok));
        for bad in [
            json!({"a": 1, "c": "t", "e": "y", "f": "1"}),
            json!({"a": "t", "e": "y", "f": "1"}),
            json!({"a": "t", "c": "t", "d": "t", "e": "y", "f": "1"}),
            json!({"a": "t", "c": "t", "e": "z", "f": "1"}),
            json!({"a": "t", "c": "t", "e": "y", "f": "0"}),
            json!({"a": "t", "c": "t", "e": "y", "f": "1", "g": "2"}),
        ] {
            assert!(!r.matches(&obj(bad.clone())), "{bad}");
        }
        assert!(rule(json!({})).matches(&obj(json!({}))));
    }

    #[test]
    fn settings_follow_the_manifest() {
        let ok = clean_settings(
            "calendar",
            &json!({ "include_past": false, "title_filter": "  Opéra ", "other": 1 }),
        )
        .unwrap();
        assert_eq!(
            Value::Object(ok),
            json!({ "include_past": false, "title_filter": "Opéra" })
        );
        // Missing or empty: the default (past events on) and no filter.
        let d = clean_settings("calendar", &json!({ "title_filter": "  " })).unwrap();
        assert_eq!(Value::Object(d), json!({ "include_past": true }));
        assert!(clean_settings("calendar", &json!({ "include_past": "no" })).is_err());
        assert!(clean_settings("calendar", &json!({ "title_filter": 3 })).is_err());
        assert!(clean_settings("calendar", &json!([1])).is_err());
        assert!(clean_settings("nope", &json!({})).is_err());
    }

    #[test]
    fn the_first_connector_by_priority_wins_an_ambiguous_source() {
        // Both a Strava trace and a calendar event: Strava wins, as in the app.
        let both = r#"{"trace":"gpx","uid":"strava:1","from":"strava","cal":"c"}"#;
        assert_eq!(connector_of(Some(both)).map(|c| c.0), Some("strava"));
        assert_eq!(all().len(), PRIORITY.len());
    }

    #[test]
    fn a_source_that_is_not_an_object_has_no_connector() {
        assert!(connector_of(Some("[1]")).is_none());
        assert!(connector_of(Some("\"x\"")).is_none());
        assert_eq!(
            connector_of(Some(r#"{"sha":"x","forge":"f"}"#)),
            Some(("forge", None))
        );
    }
}
