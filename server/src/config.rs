//! Configuration: environment variables + optional TOML file (LIFELOG_CONFIG).
//! Secrets are read from files (`*_file`), compatible with sops-nix / agenix.

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct FileConfig {
    pub listen: Option<String>,
    pub public_url: Option<String>,
    pub database_url: Option<String>,
    pub static_dir: Option<PathBuf>,
    pub timezone: Option<String>,
    /// Key that encrypts calendar links and passwords (created if missing).
    pub secret_key_file: Option<PathBuf>,
    /// Settings of connectors that have some, by connector id (`[connectors.steam] api = "…"`): the
    /// core keeps them as text and a connector reads its own with `Config::connector_setting`.
    pub connectors: BTreeMap<String, BTreeMap<String, String>>,
    /// Addresses of the reverse proxies whose `X-Forwarded-For` is believed (default: this
    /// machine, `127.0.0.1` and `::1`). Anyone else's header is ignored.
    pub trusted_proxies: Option<Vec<String>>,
    /// Private hosts the connectors (forges, calendars, Lichess) may reach: host names
    /// (`git.example.org`, `*.home.lan`), addresses or networks (`192.168.1.0/24`). Empty by
    /// default: only public addresses are reached.
    pub allow_private_hosts: Vec<String>,
    pub registration: Registration,
    pub auth: AuthConfig,
    pub webhooks: WebhooksConfig,
    pub attachments: AttachmentsConfig,
}

/// A size in the file: a number of bytes, or text such as `"500MB"` or `"1GB"`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Size {
    Bytes(u64),
    Text(String),
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct AttachmentsConfig {
    /// Where the files attached to entries are kept (default: `attachments/` next to a SQLite
    /// database, else in the working directory).
    pub dir: Option<PathBuf>,
    /// Room one user may fill (default 1GB, 0 = unlimited).
    pub max_per_user: Option<Size>,
}

/// Biggest file accepted, whatever the room left.
pub const MAX_FILE: u64 = 25 * 1024 * 1024;
/// Room per user when nothing is configured.
pub const DEFAULT_MAX_PER_USER: u64 = 1024 * 1024 * 1024;

/// `"1GB"`, `"500 MB"`, `"2048"` (bytes): binary multiples, as the app counts them.
pub fn parse_size(text: &str) -> Result<u64> {
    let t = text.trim().to_ascii_uppercase();
    let (num, unit) = t.split_at(
        t.find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(t.len()),
    );
    let mult: f64 = match unit.trim().trim_end_matches('B') {
        "" => 1.0,
        "K" | "KI" => 1024.0,
        "M" | "MI" => 1024.0 * 1024.0,
        "G" | "GI" => 1024.0 * 1024.0 * 1024.0,
        "T" | "TI" => 1024.0_f64.powi(4),
        _ => bail!("invalid size: {text}"),
    };
    let n: f64 = num
        .parse()
        .map_err(|_| anyhow::anyhow!("invalid size: {text}"))?;
    Ok((n * mult) as u64)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WebhooksConfig {
    /// Outgoing webhooks may call addresses of the local network (Home Assistant next door).
    /// Set it to false on a server shared with people you do not trust.
    pub local_targets: bool,
}
impl Default for WebhooksConfig {
    fn default() -> Self {
        Self {
            local_targets: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Registration {
    /// Allows the creation of new accounts.
    pub enabled: bool,
}
impl Default for Registration {
    fn default() -> Self {
        Self { enabled: true }
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct AuthConfig {
    pub passkey: PasskeyConfig,
    pub oidc: BTreeMap<String, OidcProvider>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PasskeyConfig {
    pub enabled: bool,
    /// A passkey alone can create an account (if `registration.enabled`).
    pub allow_registration: bool,
}
impl Default for PasskeyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            allow_registration: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OidcProvider {
    /// Display name (« Google »). Default: the key.
    pub display_name: Option<String>,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub client_secret_file: Option<PathBuf>,
    /// This provider can create new accounts (if `registration.enabled`).
    #[serde(default = "yes")]
    pub allow_registration: bool,
    #[serde(default = "default_scopes")]
    pub scopes: Vec<String>,
}
fn yes() -> bool {
    true
}
fn default_scopes() -> Vec<String> {
    vec!["openid".into(), "email".into(), "profile".into()]
}

#[derive(Debug, Clone)]
pub struct Config {
    pub listen: String,
    pub public_url: url::Url,
    pub database_url: String,
    pub static_dir: Option<PathBuf>,
    pub timezone: chrono_tz::Tz,
    pub secret_key_file: PathBuf,
    pub connectors: BTreeMap<String, BTreeMap<String, String>>,
    pub trusted_proxies: Vec<std::net::IpAddr>,
    pub allow_private: crate::net::Policy,
    pub registration_enabled: bool,
    pub passkey: PasskeyConfig,
    pub oidc: BTreeMap<String, ResolvedOidc>,
    pub webhooks_local_targets: bool,
    pub attachments_dir: PathBuf,
    /// Bytes one user may store, 0 = unlimited.
    pub attachments_max_per_user: u64,
}

#[derive(Debug, Clone)]
pub struct ResolvedOidc {
    pub display_name: String,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub allow_registration: bool,
    pub scopes: Vec<String>,
}

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

impl Config {
    /// A setting of a connector (`[connectors.<id>] <key> = "…"`), if the file gives one.
    pub fn connector_setting(&self, connector: &str, key: &str) -> Option<&str> {
        self.connectors
            .get(connector)
            .and_then(|m| m.get(key))
            .map(String::as_str)
    }

    pub fn load() -> Result<Self> {
        let file: FileConfig = match env("LIFELOG_CONFIG") {
            Some(path) => {
                let raw =
                    std::fs::read_to_string(&path).with_context(|| format!("reading {path}"))?;
                toml::from_str(&raw).with_context(|| format!("parsing {path}"))?
            }
            None => FileConfig::default(),
        };
        Self::from_parts(file)
    }

    pub fn from_parts(file: FileConfig) -> Result<Self> {
        let listen = env("LIFELOG_LISTEN")
            .or(file.listen)
            .unwrap_or_else(|| "127.0.0.1:8080".into());
        let public_url = env("LIFELOG_PUBLIC_URL")
            .or(file.public_url)
            .unwrap_or_else(|| {
                // Passkeys require a host name (not an IP): localhost by default.
                let port = listen.rsplit(':').next().unwrap_or("8080");
                format!("http://localhost:{port}")
            });
        let public_url = url::Url::parse(&public_url).context("invalid LIFELOG_PUBLIC_URL")?;
        let database_url = env("LIFELOG_DATABASE_URL")
            .or(file.database_url)
            .unwrap_or_else(|| "sqlite://lifelog.db?mode=rwc".into());
        let static_dir = env("LIFELOG_STATIC_DIR")
            .map(PathBuf::from)
            .or(file.static_dir);
        let tz_name = env("LIFELOG_TIMEZONE")
            .or(file.timezone)
            .unwrap_or_else(|| "UTC".into());
        let timezone: chrono_tz::Tz = tz_name
            .parse()
            .map_err(|_| anyhow::anyhow!("unknown time zone: {tz_name}"))?;
        let trusted_proxies = match env("LIFELOG_TRUSTED_PROXIES")
            .map(|v| v.split(',').map(|a| a.trim().to_string()).collect())
            .or(file.trusted_proxies)
        {
            Some(list) => list
                .iter()
                .filter(|a| !a.is_empty())
                .map(|a| {
                    a.parse()
                        .map_err(|_| anyhow::anyhow!("invalid trusted proxy address: {a}"))
                })
                .collect::<Result<Vec<_>>>()?,
            None => vec![[127, 0, 0, 1].into(), std::net::Ipv6Addr::LOCALHOST.into()],
        };
        let allow_private = crate::net::Policy::parse(
            &env("LIFELOG_ALLOW_PRIVATE_HOSTS")
                .map(|v| v.split(',').map(|a| a.trim().to_string()).collect())
                .unwrap_or(file.allow_private_hosts),
        )?;
        // By default the key sits next to a SQLite database, else in the working directory.
        let secret_key_file = env("LIFELOG_SECRET_KEY_FILE")
            .map(PathBuf::from)
            .or(file.secret_key_file)
            .unwrap_or_else(|| {
                let dir = database_url
                    .strip_prefix("sqlite://")
                    .map(|rest| rest.split('?').next().unwrap_or(rest))
                    .and_then(|p| std::path::Path::new(p).parent().map(PathBuf::from))
                    .unwrap_or_default();
                dir.join("lifelog-secret.key")
            });
        let registration_enabled = match env("LIFELOG_REGISTRATION") {
            Some(v) => matches!(v.as_str(), "1" | "true" | "yes" | "on"),
            None => file.registration.enabled,
        };
        let webhooks_local_targets = match env("LIFELOG_WEBHOOKS_LOCAL_TARGETS") {
            Some(v) => matches!(v.as_str(), "1" | "true" | "yes" | "on"),
            None => file.webhooks.local_targets,
        };
        let attachments_dir = env("LIFELOG_ATTACHMENTS_DIR")
            .map(PathBuf::from)
            .or(file.attachments.dir)
            .unwrap_or_else(|| {
                let dir = database_url
                    .strip_prefix("sqlite://")
                    .map(|rest| rest.split('?').next().unwrap_or(rest))
                    .and_then(|p| std::path::Path::new(p).parent().map(PathBuf::from))
                    .unwrap_or_default();
                dir.join("attachments")
            });
        let attachments_max_per_user = match (
            env("LIFELOG_ATTACHMENTS_MAX_PER_USER"),
            file.attachments.max_per_user,
        ) {
            (Some(v), _) => parse_size(&v)?,
            (None, Some(Size::Bytes(n))) => n,
            (None, Some(Size::Text(t))) => parse_size(&t)?,
            (None, None) => DEFAULT_MAX_PER_USER,
        };
        let mut oidc = BTreeMap::new();
        for (key, p) in file.auth.oidc {
            if !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                bail!("invalid OIDC provider name: {key}");
            }
            let client_secret = match (&p.client_secret, &p.client_secret_file) {
                (Some(s), _) => Some(s.clone()),
                (None, Some(path)) => Some(
                    std::fs::read_to_string(path)
                        .with_context(|| format!("reading the OIDC secret {}", path.display()))?
                        .trim()
                        .to_string(),
                ),
                (None, None) => None,
            };
            oidc.insert(
                key.clone(),
                ResolvedOidc {
                    display_name: p.display_name.clone().unwrap_or_else(|| key.clone()),
                    issuer: p.issuer,
                    client_id: p.client_id,
                    client_secret,
                    allow_registration: p.allow_registration,
                    scopes: p.scopes,
                },
            );
        }
        Ok(Self {
            listen,
            public_url,
            database_url,
            static_dir,
            timezone,
            secret_key_file,
            connectors: file.connectors,
            trusted_proxies,
            allow_private,
            registration_enabled,
            passkey: file.auth.passkey,
            oidc,
            webhooks_local_targets,
            attachments_dir,
            attachments_max_per_user,
        })
    }

    pub fn secure_cookies(&self) -> bool {
        self.public_url.scheme() == "https"
    }
}
