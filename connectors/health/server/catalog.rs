//! What the Health types are: which kind of entry each makes, which values it carries (slots),
//! and how the types that flood the file (steps, heart rate) are grouped.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Workout,
    Sleep,
    Bp,
    Quantity,
    Category,
}

/// `Each`: one entry per sample. `DaySum` / `DayAvg`: one entry per day.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Aggregation {
    Each,
    DaySum,
    DayAvg,
}

impl Aggregation {
    pub fn parse(s: &str) -> Self {
        match s {
            "day-sum" => Self::DaySum,
            "day-avg" => Self::DayAvg,
            _ => Self::Each,
        }
    }
}

pub const SLEEP: &str = "HKCategoryTypeIdentifierSleepAnalysis";
pub const BP_SYSTOLIC: &str = "HKQuantityTypeIdentifierBloodPressureSystolic";
pub const BP_DIASTOLIC: &str = "HKQuantityTypeIdentifierBloodPressureDiastolic";

/// The key under which a record is listed: blood pressure is one row, not two.
pub fn key_of_record(t: &str) -> Option<(String, Kind)> {
    if t == SLEEP {
        Some(("sleep".into(), Kind::Sleep))
    } else if t == BP_SYSTOLIC || t == BP_DIASTOLIC {
        Some(("bp".into(), Kind::Bp))
    } else if t.starts_with("HKQuantityTypeIdentifier") {
        Some((t.into(), Kind::Quantity))
    } else if t.starts_with("HKCategoryTypeIdentifier") {
        Some((t.into(), Kind::Category))
    } else {
        None
    }
}

pub fn workout_key(activity: &str) -> String {
    format!("workout:{activity}")
}

pub fn kind_of_key(key: &str) -> Kind {
    if key == "sleep" {
        Kind::Sleep
    } else if key == "bp" {
        Kind::Bp
    } else if key.starts_with("workout:") {
        Kind::Workout
    } else if key.starts_with("HKCategoryTypeIdentifier") {
        Kind::Category
    } else {
        Kind::Quantity
    }
}

/// The ids of the values an entry of this key carries, in the order they are written.
pub fn slots_of(key: &str) -> &'static [&'static str] {
    match kind_of_key(key) {
        Kind::Workout => &["distance", "duration", "energy"],
        Kind::Bp => &["systolic", "diastolic"],
        Kind::Quantity => &["value"],
        _ => &[],
    }
}

/// Converts a sample to the unit of its slot (kg, cm, km, kcal, °C, %, bpm); others are kept.
pub fn normalize(value: f64, unit: &str) -> f64 {
    match unit {
        "lb" => value * 0.45359237,
        "st" => value * 6.35029318,
        "g" => value / 1000.0,
        "m" => value * 100.0,
        "in" => value * 2.54,
        "ft" => value * 30.48,
        "mi" => value * 1.609344,
        "degF" => (value - 32.0) * 5.0 / 9.0,
        "kJ" => value / 4.184,
        "%" if value <= 1.0 => value * 100.0,
        _ => value,
    }
}

/// The unit `normalize` leaves a sample in.
pub fn normalized_unit(unit: &str) -> &str {
    match unit {
        "lb" | "st" | "g" => "kg",
        "m" | "in" | "ft" => "cm",
        "mi" => "km",
        "degF" => "degC",
        "kJ" => "kcal",
        _ => unit,
    }
}

pub fn is_asleep(v: Option<&str>) -> bool {
    v.is_some_and(|v| v.contains("Asleep"))
}
pub fn is_in_bed(v: Option<&str>) -> bool {
    v.is_some_and(|v| v.contains("InBed"))
}

/// « HKCategoryValueNotApplicable » → « Not applicable ».
pub fn category_label(v: Option<&str>) -> Option<String> {
    let v = v.filter(|v| !v.is_empty())?;
    let s = v.strip_prefix("HKCategoryValue").unwrap_or(v);
    let mut words = String::new();
    let chars: Vec<char> = s.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        let prev = i.checked_sub(1).map(|j| chars[j]);
        let next = chars.get(i + 1);
        let split = c.is_uppercase()
            && prev.is_some_and(|p| {
                p.is_lowercase()
                    || p.is_ascii_digit()
                    || (p.is_uppercase() && next.is_some_and(|n| n.is_lowercase()))
            });
        if split {
            words.push(' ');
        }
        words.extend(c.to_lowercase());
    }
    let mut it = words.chars();
    it.next()
        .map(|f| f.to_uppercase().collect::<String>() + it.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_blood_pressure_as_one_row() {
        assert_eq!(key_of_record(BP_SYSTOLIC).unwrap().0, "bp");
        assert_eq!(key_of_record(BP_DIASTOLIC).unwrap().0, "bp");
        assert_eq!(key_of_record(SLEEP).unwrap().1, Kind::Sleep);
        assert_eq!(
            key_of_record("HKQuantityTypeIdentifierStepCount")
                .unwrap()
                .1,
            Kind::Quantity
        );
        assert_eq!(
            key_of_record("HKCategoryTypeIdentifierMindfulSession")
                .unwrap()
                .1,
            Kind::Category
        );
        assert!(key_of_record("HKDataTypeIdentifierX").is_none());
    }

    #[test]
    fn knows_the_slots_and_kinds() {
        assert_eq!(
            slots_of("workout:HKWorkoutActivityTypeRunning"),
            ["distance", "duration", "energy"]
        );
        assert_eq!(slots_of("bp"), ["systolic", "diastolic"]);
        assert_eq!(slots_of("HKQuantityTypeIdentifierBodyMass"), ["value"]);
        assert!(slots_of("sleep").is_empty());
        assert_eq!(
            kind_of_key("HKCategoryTypeIdentifierMindfulSession"),
            Kind::Category
        );
        assert_eq!(Aggregation::parse("day-avg"), Aggregation::DayAvg);
        assert_eq!(Aggregation::parse("x"), Aggregation::Each);
    }

    #[test]
    fn converts_units_like_the_app() {
        assert!((normalize(150.0, "lb") - 68.0388555).abs() < 1e-6);
        assert!((normalize(1.8, "m") - 180.0).abs() < 1e-9);
        assert!((normalize(212.0, "degF") - 100.0).abs() < 1e-9);
        assert_eq!(normalize(0.97, "%"), 97.0);
        assert_eq!(normalize(97.0, "%"), 97.0);
        assert_eq!(normalize(5.0, "bpm"), 5.0);
        // What it says of the unit is what it did to the value.
        for unit in ["lb", "st", "g", "m", "in", "ft", "mi", "kJ", "km", "count/min"] {
            let k = crate::units::factor(unit, normalized_unit(unit)).unwrap();
            assert!((normalize(7.0, unit) - 7.0 * k).abs() < 1e-6, "{unit}");
        }
        assert_eq!(normalized_unit("degF"), "degC");
    }

    #[test]
    fn names_category_values() {
        assert_eq!(
            category_label(Some("HKCategoryValueNotApplicable")).as_deref(),
            Some("Not applicable")
        );
        assert_eq!(
            category_label(Some("HKCategoryValueSleepAnalysisAsleepREM")).as_deref(),
            Some("Sleep analysis asleep rem")
        );
        assert_eq!(category_label(None), None);
        assert!(is_asleep(Some("HKCategoryValueSleepAnalysisAsleepCore")));
        assert!(is_in_bed(Some("HKCategoryValueSleepAnalysisInBed")));
    }
}
