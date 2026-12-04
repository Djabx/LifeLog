//! The name and icon a user gives to a source of entries (a forge account, a calendar).

use serde::Deserialize;

#[derive(Deserialize)]
pub struct Look {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    icon: Option<String>,
}

impl Look {
    /// The name, trimmed. Empty means the default one.
    pub fn name(&self) -> Option<String> {
        clean(self.name.as_deref(), 60)
    }

    /// The icon (an emoji or two), trimmed. Empty means the default one.
    pub fn icon(&self) -> Option<String> {
        clean(self.icon.as_deref(), 8)
    }
}

fn clean(s: Option<&str>, max: usize) -> Option<String> {
    let s = s?.trim();
    (!s.is_empty()).then(|| s.chars().take(max).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_means_default() {
        let l: Look = serde_json::from_str(r#"{"name":"  Perso  ","icon":" "}"#).unwrap();
        assert_eq!(l.name().as_deref(), Some("Perso"));
        assert_eq!(l.icon(), None);
        let l: Look = serde_json::from_str("{}").unwrap();
        assert_eq!((l.name(), l.icon()), (None, None));
        let l: Look =
            serde_json::from_str(&format!(r#"{{"name":"{}"}}"#, "x".repeat(100))).unwrap();
        assert_eq!(l.name().unwrap().chars().count(), 60);
    }
}
