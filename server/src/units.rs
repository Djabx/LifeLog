//! What the units of the measures mean (ADR 0097): the table shared with the app
//! (`connectors/units.json`, see `app/src/lib/domain/units.ts`). A tile keeps its units as they were
//! written (a UCUM code from the picker, or the person's own text), so whatever reads one goes
//! through here, never through a list of names of its own.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Debug, Deserialize)]
pub struct Unit {
    /// The UCUM code.
    pub code: String,
    /// Other ways it is written: by hand, or by a source.
    pub aliases: Vec<String>,
    /// Units of one family convert into each other.
    pub family: String,
    /// How many of the family's base unit it makes.
    pub factor: f64,
}

#[derive(Deserialize)]
struct File {
    units: Vec<Unit>,
}

struct Table {
    units: Vec<Unit>,
    exact: HashMap<String, usize>,
    any_case: HashMap<String, usize>,
}

static TABLE: LazyLock<Table> = LazyLock::new(|| {
    let File { units } = serde_json::from_str(include_str!("../../connectors/units.json"))
        .expect("connectors/units.json");
    let (mut exact, mut any_case) = (HashMap::new(), HashMap::new());
    for (i, u) in units.iter().enumerate() {
        for name in std::iter::once(&u.code).chain(&u.aliases) {
            exact.insert(name.clone(), i);
            any_case.entry(name.to_lowercase()).or_insert(i);
        }
    }
    Table {
        units,
        exact,
        any_case,
    }
});

/// The unit a text names, or none when the table does not know it. « Cal » is not « cal ».
pub fn find(written: &str) -> Option<&'static Unit> {
    let u = written.trim();
    let t = &*TABLE;
    let i = t
        .exact
        .get(u)
        .or_else(|| t.any_case.get(&u.to_lowercase()))?;
    Some(&t.units[*i])
}

/// Whether two texts name the same unit of the table.
pub fn same(a: &str, b: &str) -> bool {
    matches!((find(a), find(b)), (Some(a), Some(b)) if a.code == b.code)
}

/// What to multiply a value in `from` by to get it in `to`; none when one is unknown or they do
/// not convert.
pub fn factor(from: &str, to: &str) -> Option<f64> {
    let (a, b) = (find(from)?, find(to)?);
    if a.code == b.code {
        return Some(1.0);
    }
    (a.family == b.family).then_some(a.factor / b.factor)
}

/// The same for a value whose field is already chosen (by the person, or by its place): a unit the
/// table does not know says nothing against it, so the value goes as it is. None only when both are
/// known and do not convert: the value would be wrong there.
pub fn field_factor(from: &str, to: &str) -> Option<f64> {
    match (find(from), find(to)) {
        (Some(_), Some(_)) => factor(from, to),
        _ => Some(1.0),
    }
}

/// Which field of a tile (`units`, in their order) takes a value in `from`, and what to multiply it
/// by: the first one it converts to, else the first whose unit says nothing.
pub fn place(from: &str, units: &[String]) -> Option<(usize, f64)> {
    let first = |f: fn(&str, &str) -> Option<f64>| {
        units
            .iter()
            .enumerate()
            .find_map(|(i, u)| Some((i, f(from, u)?)))
    };
    first(factor).or_else(|| first(field_factor))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_unit_is_known_by_its_code_or_another_name() {
        for (a, b) in [
            ("mi", "[mi_i]"),
            (" BPM ", "/min"),
            ("lb", "[lb_av]"),
            ("pas", "{steps}"),
            ("mmHg", "mm[Hg]"),
            ("Cal", "kcal"),
        ] {
            assert!(same(a, b), "{a} {b}");
        }
        assert!(!same("Cal", "cal"));
        assert!(!same("parsec", "parsec") && find("").is_none());
    }

    #[test]
    fn values_convert_within_a_family() {
        let near = |a: Option<f64>, b: f64| (a.unwrap() - b).abs() < 1e-9;
        assert!(near(factor("km", "[mi_i]"), 1.0 / 1.609344));
        assert!(near(factor("kg", "[lb_av]"), 1.0 / 0.45359237));
        assert!(near(factor("s", "h"), 1.0 / 3600.0));
        assert_eq!(factor("km", "kg"), None);
        assert_eq!(factor("km", ""), None);
        assert_eq!(field_factor("km", "kg"), None);
        assert_eq!(field_factor("%", "points"), Some(1.0));
    }

    #[test]
    fn a_value_goes_to_the_field_that_can_hold_it() {
        let put = |units: &[&str]| {
            place(
                "min",
                &units.iter().map(|u| u.to_string()).collect::<Vec<_>>(),
            )
        };
        assert_eq!(put(&["km", "", "h"]), Some((2, 1.0 / 60.0)));
        assert_eq!(put(&["km", "", "x"]), Some((1, 1.0)));
        assert_eq!(put(&["km", "★"]), None);
        assert_eq!(put(&[]), None);
    }
}
