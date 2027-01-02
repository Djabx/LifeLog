//! What the server needs to know of the connector manifests (`connectors/<id>/manifest.json`):
//! how to tell which connector an entry's `source` comes from, and how connectors are
//! deduplicated. The files are the ones of the shared `connectors` directory, which the app
//! reads too (`build.rs` finds them).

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

/// What `clean` gives: the plain values and the secrets, apart.
type Cleaned = (Map<String, Value>, Map<String, Value>);

/// A field of a manifest form: all the server needs of it is its key, type, start value and rules.
#[derive(Debug, Deserialize)]
struct Field {
    key: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    default: Value,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    options: Vec<FieldOption>,
    /// Shown (and so required, if it is) only for these values of another field.
    #[serde(default)]
    show_when: Option<When>,
}

#[derive(Debug, Deserialize)]
struct When {
    field: String,
    #[serde(rename = "in")]
    values: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct FieldOption {
    value: String,
}

#[derive(Debug, Deserialize)]
struct Schedule {
    interval_min: u64,
}

#[derive(Debug, Default, Deserialize)]
struct Form {
    #[serde(default)]
    fields: Vec<Field>,
}

#[derive(Debug, Deserialize)]
pub struct Manifest {
    pub id: &'static str,
    /// Smaller first: settles a source that matches several connectors (a malformed one).
    pub priority: u32,
    /// Connectors that cannot feed the same tile as this one.
    #[serde(default)]
    pub excludes: Vec<&'static str>,
    /// The error code when a tile is already fed by this connector and another excludes it:
    /// `<id>.tile_follows`, made once.
    #[serde(skip)]
    pub tile_follows: &'static str,
    /// Its links can read their history again to complete what is there (ADR 0098).
    #[serde(default)]
    pub reread: bool,
    source: Source,
    dedupe: Option<Dedupe>,
    /// The account form (what identifies the account, and its secrets).
    #[serde(default)]
    form: Form,
    #[serde(default)]
    schedule: Option<Schedule>,
    /// What can be chosen for each thing read (a linked calendar, a Steam link to a tile).
    #[serde(default)]
    settings: Form,
}

/// What a request sent for a form, checked against the fields of the manifest: only the declared
/// fields are kept, with the right type (text is trimmed and an empty one is left out), what is
/// missing takes the default, a `required` one must be there, a choice must be one of its options.
/// `secret` fields come apart, in the second map. Not valid: says which field.
fn clean(fields: &[Field], input: &Value) -> Result<Cleaned, String> {
    let given = match input {
        Value::Object(o) => o.clone(),
        Value::Null => Map::new(),
        _ => return Err("the values must be an object".into()),
    };
    let (mut open, mut secret) = (Map::new(), Map::new());
    for f in fields {
        if f.kind == "note" {
            continue;
        }
        let v = given
            .get(&f.key)
            .filter(|v| !v.is_null())
            .unwrap_or(&f.default);
        let value = match (f.kind.as_str(), v) {
            ("checkbox", Value::Bool(_)) => Some(v.clone()),
            ("text" | "secret" | "choice", Value::String(s)) => {
                let s = s.trim();
                if f.kind == "choice" && !f.options.iter().any(|o| o.value == s) {
                    return Err(format!("{} is not one of the choices", f.key));
                }
                (!s.is_empty()).then(|| Value::String(s.chars().take(500).collect()))
            }
            ("checkbox", Value::Null) => Some(Value::Bool(false)),
            (_, Value::Null) => None,
            (kind, _) => return Err(format!("{} must be a {kind} value", f.key)),
        };
        let shown = f.show_when.as_ref().is_none_or(|w| {
            open.get(&w.field)
                .and_then(Value::as_str)
                .is_some_and(|v| w.values.iter().any(|x| x == v))
        });
        if let Some(value) = value.filter(|_| shown) {
            if f.kind == "secret" {
                secret.insert(f.key.clone(), value);
            } else {
                open.insert(f.key.clone(), value);
            }
        }
        if shown && f.required && !open.contains_key(&f.key) && !secret.contains_key(&f.key) {
            return Err(format!("{} is required", f.key));
        }
    }
    Ok((open, secret))
}

fn manifest(connector: &str) -> Result<&'static Manifest, String> {
    all()
        .iter()
        .find(|m| m.id == connector)
        .ok_or_else(|| format!("unknown connector {connector}"))
}

/// The connectors that `connector` cannot share a tile with (its manifest's `excludes`), with
/// the error code for each.
pub fn excluded_by(connector: &str) -> Vec<(&'static str, &'static str)> {
    let Ok(m) = manifest(connector) else {
        return vec![];
    };
    all()
        .iter()
        .filter(|o| m.excludes.contains(&o.id))
        .map(|o| (o.id, o.tile_follows))
        .collect()
}

/// Whether two connectors cannot feed the same tile (either one excludes the other).
pub fn exclusive(a: &str, b: &str) -> bool {
    a != b
        && (excluded_by(a).iter().any(|(o, _)| *o == b)
            || excluded_by(b).iter().any(|(o, _)| *o == a))
}

/// The settings sent for a connector's things (a linked calendar, a Steam link), checked against
/// the `settings` of its manifest.
pub fn clean_settings(connector: &str, input: &Value) -> Result<Map<String, Value>, String> {
    Ok(clean(&manifest(connector)?.settings.fields, input)?.0)
}

/// What a request sent for a connector's account, checked against the `form` of its manifest:
/// the plain values, and the secrets (to be sealed) apart.
pub fn clean_account(connector: &str, input: &Value) -> Result<Cleaned, String> {
    clean(&manifest(connector)?.form.fields, input)
}

/// New secrets sent for an account that exists: only the secret fields its form has for it (the ones
/// it keeps already, or that its settings show), each optional, at least one.
pub fn clean_secrets(
    connector: &str,
    settings: &Map<String, Value>,
    kept: &Map<String, Value>,
    input: &Value,
) -> Result<Map<String, Value>, String> {
    let mut out = Map::new();
    let fields = &manifest(connector)?.form.fields;
    // A choice that the account does not keep (CalDAV, whose server says it all) is the one the form
    // starts with.
    let picked = |key: &str| {
        settings
            .get(key)
            .or_else(|| fields.iter().find(|f| f.key == key).map(|f| &f.default))
            .and_then(Value::as_str)
    };
    for f in fields {
        let shown = f
            .show_when
            .as_ref()
            .is_none_or(|w| picked(&w.field).is_some_and(|v| w.values.iter().any(|x| x == v)));
        if f.kind != "secret" || !(shown || kept.contains_key(&f.key)) {
            continue;
        }
        match input.get(&f.key) {
            None | Some(Value::Null) => {}
            Some(Value::String(s)) => {
                let s = s.trim();
                if !s.is_empty() {
                    let s: String = s.chars().take(500).collect();
                    out.insert(f.key.clone(), Value::String(s));
                }
            }
            Some(_) => return Err(format!("{} must be a secret value", f.key)),
        }
    }
    if out.is_empty() {
        return Err("nothing to replace".into());
    }
    Ok(out)
}

/// How often the manifest says a live connector is read (an hour when it says nothing).
pub fn interval(connector: &str) -> std::time::Duration {
    let minutes = manifest(connector)
        .ok()
        .and_then(|m| m.schedule.as_ref())
        .map_or(60, |s| s.interval_min);
    std::time::Duration::from_secs(minutes * 60)
}

/// The connectors that are read on a schedule (their manifest has a `schedule`), best first.
pub fn scheduled() -> Vec<&'static str> {
    all()
        .iter()
        .filter(|m| m.schedule.is_some())
        .map(|m| m.id)
        .collect()
}

/// Whether the links of a connector can read their history again to complete what is there.
pub fn rereads(connector: &str) -> bool {
    all().iter().any(|m| m.id == connector && m.reread)
}

/// Whether the manifest knows this connector (and so its routes may serve it).
pub fn exists(connector: &str) -> bool {
    manifest(connector).is_ok()
}

/// The manifests of `../connectors/*/manifest.json`, found by build.rs.
const FILES: &[&str] = include!(concat!(env!("OUT_DIR"), "/connector_manifests.rs"));

/// Every connector, best first (by their `priority`, as in the app).
pub fn all() -> &'static [Manifest] {
    static ALL: OnceLock<Vec<Manifest>> = OnceLock::new();
    ALL.get_or_init(|| {
        let mut all: Vec<Manifest> = FILES
            .iter()
            .map(|f| {
                let mut m: Manifest = serde_json::from_str(f).expect("manifest");
                m.tile_follows = Box::leak(format!("{}.tile_follows", m.id).into_boxed_str());
                m
            })
            .collect();
        all.sort_by_key(|m| (m.priority, m.id));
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

/// A connector whose entries can be duplicates of another's (see [`Dedupe`]), with a necessary
/// condition, in SQL on `event.source`, for an entry to be its own: each key its rule requires is
/// there. It narrows what the server reads; the exact rule is checked on the rows read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deduped {
    pub id: &'static str,
    pub dedupe: Dedupe,
    pub sql: String,
}

/// The deduplicated connectors of `manifests`, from their manifest alone (no connector named in code).
pub fn deduped_in(manifests: &[Manifest]) -> Vec<Deduped> {
    manifests
        .iter()
        .filter_map(|m| {
            let dedupe = m.dedupe?;
            let keys: Vec<String> = m
                .source
                .rule
                .has
                .iter()
                .map(|k| format!("source LIKE '%\"{}\":%'", k.replace('\'', "''")))
                .collect();
            let sql = if keys.is_empty() {
                "source IS NOT NULL".to_string()
            } else {
                keys.join(" AND ")
            };
            Some(Deduped {
                id: m.id,
                dedupe,
                sql,
            })
        })
        .collect()
}

/// [`deduped_in`] for the connectors of this build.
pub fn deduped() -> Vec<Deduped> {
    deduped_in(all())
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
    fn forges_and_calendars_exclude_each_other() {
        assert_eq!(
            excluded_by("forge"),
            [("calendar", "calendar.tile_follows")]
        );
        assert_eq!(excluded_by("calendar"), [("forge", "forge.tile_follows")]);
        assert!(excluded_by("steam").is_empty() && excluded_by("nope").is_empty());
        assert!(exclusive("forge", "calendar") && exclusive("calendar", "forge"));
        assert!(!exclusive("forge", "forge") && !exclusive("forge", "steam"));
    }

    #[test]
    fn the_deduplicated_connectors_come_from_the_manifests() {
        let fake: Vec<Manifest> = [
            json!({"id": "garmin", "priority": 0, "source": {"key": "garmin", "match": {"has": ["garmin", "uid"]}},
                   "dedupe": {"group": "outing", "rank": 3}}),
            json!({"id": "notes", "priority": 0, "source": {"key": "notes", "match": {"has": ["notes"]}}, "dedupe": null}),
            json!({"id": "loose", "priority": 0, "source": {"key": "loose", "match": {"any": ["a", "b"]}},
                   "dedupe": {"group": "outing", "rank": 0}}),
        ]
        .into_iter()
        .map(|v| serde_json::from_str(Box::leak(v.to_string().into_boxed_str())).unwrap())
        .collect();
        let d = deduped_in(&fake);
        assert_eq!(d.len(), 2);
        assert_eq!(d[0].id, "garmin");
        assert_eq!(d[0].dedupe.group, "outing");
        assert_eq!(
            d[0].sql,
            r#"source LIKE '%"garmin":%' AND source LIKE '%"uid":%'"#
        );
        assert_eq!(d[1].sql, "source IS NOT NULL");
        // This build: Apple Health, GPS files, Strava and Garmin are one group.
        let ids: Vec<&str> = deduped().iter().map(|d| d.id).collect();
        assert_eq!(ids, ["health", "garmin", "strava", "trace"]);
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
        let order: Vec<&str> = all().iter().map(|m| m.id).collect();
        assert_eq!(
            order,
            ["forge", "health", "garmin", "strava", "trace", "lichess", "steam", "calendar"]
        );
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
