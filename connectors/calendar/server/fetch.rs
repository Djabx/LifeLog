//! Reading a calendar over HTTP: a published link (webcal / https), or a CalDAV account.

use crate::error::{coded, Coded};
use anyhow::Result;
use reqwest::{Method, StatusCode};
use std::net::IpAddr;
use std::time::Duration;
use url::Url;

/// Largest calendar we read (a few thousand events take well under 1 MB).
const MAX_BYTES: usize = 20 * 1024 * 1024;

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("LifeLog/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .expect("HTTP client")
}

/// Accepts `webcal://` (turned into https) and `https://` links to a public host.
///
/// The server fetches what a user types: plain http and addresses of the local network are
/// refused, so a link cannot be used to probe services next to the server.
pub fn check_url(raw: &str) -> Result<Url> {
    let raw = raw.trim();
    let fixed = match raw.split_once("://") {
        Some((s, rest))
            if s.eq_ignore_ascii_case("webcal") || s.eq_ignore_ascii_case("webcals") =>
        {
            format!("https://{rest}")
        }
        _ => raw.to_string(),
    };
    let url = Url::parse(&fixed).map_err(|_| coded("calendar.bad_url", "adresse invalide"))?;
    if url.scheme() != "https" {
        return Err(coded(
            "calendar.bad_scheme",
            "l'adresse doit commencer par https:// ou webcal://",
        ));
    }
    match url.host() {
        Some(url::Host::Domain(d)) => {
            let d = d.to_ascii_lowercase();
            if d == "localhost"
                || d.ends_with(".localhost")
                || d.ends_with(".local")
                || !d.contains('.')
            {
                return Err(coded("calendar.local_refused", "adresse locale refusée"));
            }
        }
        Some(url::Host::Ipv4(ip)) if !public(IpAddr::V4(ip)) => {
            return Err(coded("calendar.local_refused", "adresse locale refusée"))
        }
        Some(url::Host::Ipv6(ip)) if !public(IpAddr::V6(ip)) => {
            return Err(coded("calendar.local_refused", "adresse locale refusée"))
        }
        Some(_) => {}
        None => return Err(coded("calendar.bad_url", "adresse invalide")),
    }
    Ok(url)
}

/// Whether an address is on the internet (not loopback, private, link-local or CGNAT).
pub(crate) fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_broadcast()
                || v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]))
        }
        IpAddr::V6(v) => {
            !(v.is_loopback()
                || v.is_unspecified()
                || (v.segments()[0] & 0xfe00) == 0xfc00
                || (v.segments()[0] & 0xffc0) == 0xfe80)
        }
    }
}

async fn body(res: reqwest::Response) -> Result<String> {
    if res.content_length().is_some_and(|n| n as usize > MAX_BYTES) {
        return Err(coded("calendar.too_big", "calendrier trop gros"));
    }
    let bytes = res.bytes().await.map_err(|e| hide(e, "read"))?;
    if bytes.len() > MAX_BYTES {
        return Err(coded("calendar.too_big", "calendrier trop gros"));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// A network error, without its URL: a calendar link is a secret, and errors are shown and logged.
fn hide(e: reqwest::Error, step: &str) -> anyhow::Error {
    let (why, fr) = if e.is_timeout() {
        ("timeout", "délai dépassé")
    } else if e.is_connect() {
        ("connect", "connexion impossible")
    } else if e.is_redirect() {
        ("redirect", "trop de redirections")
    } else {
        ("network", "erreur réseau")
    };
    let what = match step {
        "read" => "lecture du calendrier",
        "caldav" => "serveur CalDAV injoignable",
        _ => "calendrier injoignable",
    };
    Coded::new("calendar.network", format!("{what} ({fr})"))
        .with("step", step)
        .with("why", why)
        .into()
}

fn http_error(status: StatusCode) -> anyhow::Error {
    match status.as_u16() {
        401 | 403 => coded(
            "calendar.access_refused",
            "accès refusé : vérifie l'identifiant et le mot de passe",
        ),
        404 | 410 => coded(
            "calendar.not_found",
            "calendrier introuvable (lien désactivé ?)",
        ),
        s => Coded::new(
            "calendar.status",
            format!("le serveur du calendrier a répondu {s}"),
        )
        .with("status", s)
        .into(),
    }
}

/// Downloads a published calendar (`.ics`).
pub async fn link(http: &reqwest::Client, url: &str) -> Result<String> {
    let url = check_url(url)?;
    let res = http.get(url).send().await.map_err(|e| hide(e, "fetch"))?;
    if !res.status().is_success() {
        return Err(http_error(res.status()));
    }
    let text = body(res).await?;
    if !text.trim_start().starts_with("BEGIN:VCALENDAR") {
        return Err(coded(
            "calendar.not_ics",
            "ce lien ne donne pas un calendrier",
        ));
    }
    Ok(text)
}

pub struct Account<'a> {
    pub server: &'a str,
    pub username: &'a str,
    pub password: &'a str,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RemoteCalendar {
    pub url: String,
    pub name: String,
    pub color: Option<String>,
}

async fn dav(
    http: &reqwest::Client,
    acc: &Account<'_>,
    method: &str,
    url: &Url,
    depth: &str,
    xml: &str,
) -> Result<(Url, String)> {
    let res = http
        .request(Method::from_bytes(method.as_bytes())?, url.clone())
        .basic_auth(acc.username, Some(acc.password))
        .header("Depth", depth)
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(xml.to_string())
        .send()
        .await
        .map_err(|e| hide(e, "caldav"))?;
    let status = res.status();
    let final_url = res.url().clone();
    // Host only: paths hold account ids, and a published link is a secret.
    tracing::debug!(
        "CalDAV {method} {} -> {status}",
        final_url.host_str().unwrap_or("?")
    );
    if status != StatusCode::MULTI_STATUS && !status.is_success() {
        return Err(http_error(status));
    }
    Ok((final_url, body(res).await?))
}

const DAV: &str = "DAV:";
const CALDAV: &str = "urn:ietf:params:xml:ns:caldav";

fn first_href(doc: &roxmltree::Document, prop: &str) -> Option<String> {
    doc.descendants()
        .find(|n| n.has_tag_name((DAV, prop)) || n.has_tag_name((CALDAV, prop)))?
        .descendants()
        .find(|n| n.has_tag_name((DAV, "href")))?
        .text()
        .map(|s| s.trim().to_string())
}

/// Finds the calendars of an account (including the ones shared with it).
pub async fn list(http: &reqwest::Client, acc: &Account<'_>) -> Result<Vec<RemoteCalendar>> {
    let base = check_url(acc.server)?;
    // 1. Who am I? Servers answer on their root, or on /.well-known/caldav.
    let who = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
    let mut principal = None;
    let mut first_err = None;
    for start in [base.clone(), base.join("/.well-known/caldav")?] {
        match dav(http, acc, "PROPFIND", &start, "0", who).await {
            Ok((at, xml)) => {
                let doc = roxmltree::Document::parse(&xml)
                    .map_err(|_| coded("calendar.unreadable", "réponse CalDAV illisible"))?;
                if let Some(h) = first_href(&doc, "current-user-principal") {
                    principal = Some(at.join(&h)?);
                    break;
                }
            }
            Err(e) => {
                first_err.get_or_insert(e);
            }
        }
    }
    if principal.is_none() {
        if let Some(e) = first_err {
            return Err(e);
        }
    }
    let principal =
        principal.ok_or_else(|| coded("calendar.unsupported", "ce serveur ne propose pas CalDAV"))?;
    // 2. Where are my calendars?
    let home = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>"#;
    let (at, xml) = dav(http, acc, "PROPFIND", &principal, "0", home).await?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|_| coded("calendar.unreadable", "réponse CalDAV illisible"))?;
    let home = at.join(
        &first_href(&doc, "calendar-home-set")
            .ok_or_else(|| coded("calendar.no_calendar", "aucun calendrier"))?,
    )?;
    check_url(home.as_str())?;
    // 3. Which ones hold events?
    let props = r#"<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><a:calendar-color/></d:prop></d:propfind>"#;
    let (at, xml) = dav(http, acc, "PROPFIND", &home, "1", props).await?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|_| coded("calendar.unreadable", "réponse CalDAV illisible"))?;
    let mut out = Vec::new();
    for resp in doc
        .descendants()
        .filter(|n| n.has_tag_name((DAV, "response")))
    {
        let Some(href) = resp
            .children()
            .find(|n| n.has_tag_name((DAV, "href")))
            .and_then(|n| n.text())
        else {
            continue;
        };
        let is_cal = resp.descendants().any(|n| {
            n.has_tag_name((DAV, "resourcetype"))
                && n.children().any(|c| c.has_tag_name((CALDAV, "calendar")))
        });
        let comps: Vec<&str> = resp
            .descendants()
            .filter(|n| n.has_tag_name((CALDAV, "comp")))
            .filter_map(|n| n.attribute("name"))
            .collect();
        if !is_cal || !(comps.is_empty() || comps.contains(&"VEVENT")) {
            continue;
        }
        let text = |tag: (&str, &str)| {
            resp.descendants()
                .find(|n| n.has_tag_name(tag))
                .and_then(|n| n.text())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        let url = at.join(href.trim())?;
        out.push(RemoteCalendar {
            name: text((DAV, "displayname")).unwrap_or_else(|| {
                url.path_segments()
                    .and_then(|mut s| s.rfind(|x| !x.is_empty()).map(str::to_string))
                    .unwrap_or_default()
            }),
            color: text(("http://apple.com/ns/ical/", "calendar-color"))
                .map(|c| c.chars().take(7).collect()),
            url: url.to_string(),
        });
    }
    out.sort_by_key(|c| c.name.to_lowercase());
    Ok(out)
}

/// Downloads the events of one CalDAV calendar, as one iCalendar text per event.
pub async fn events(
    http: &reqwest::Client,
    acc: &Account<'_>,
    calendar: &str,
) -> Result<Vec<String>> {
    let url = check_url(calendar)?;
    let query = r#"<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>"#;
    let (_, xml) = dav(http, acc, "REPORT", &url, "1", query).await?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|_| coded("calendar.unreadable", "réponse CalDAV illisible"))?;
    Ok(doc
        .descendants()
        .filter(|n| n.has_tag_name((CALDAV, "calendar-data")))
        .filter_map(|n| {
            // The text may be split around CDATA sections.
            let t: String = n
                .descendants()
                .filter(|c| c.is_text())
                .filter_map(|c| c.text())
                .collect();
            (!t.trim().is_empty()).then_some(t)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls() {
        assert_eq!(
            check_url("webcal://p52-caldav.icloud.com/published/2/abc")
                .unwrap()
                .as_str(),
            "https://p52-caldav.icloud.com/published/2/abc"
        );
        assert!(check_url("http://example.org/a.ics").is_err());
        assert!(check_url("https://localhost/a.ics").is_err());
        assert!(check_url("https://192.168.1.2/a.ics").is_err());
        assert!(check_url("https://[::1]/a.ics").is_err());
        assert!(check_url("https://nas/a.ics").is_err());
        assert!(check_url("https://8.8.8.8/a.ics").is_ok());
    }
}
