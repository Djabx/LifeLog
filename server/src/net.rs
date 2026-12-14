//! Reaching the internet on a user's behalf: the HTTP client of the connectors, and the check
//! that an address a user typed is a public https one (calendars, forges, Lichess, and the
//! outgoing webhooks' resolved addresses).

use crate::error::coded;
use anyhow::Result;
use std::net::IpAddr;
use std::time::Duration;
use url::Url;

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("LifeLog/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .expect("HTTP client")
}

/// Accepts `https://` links to a public host (and `webcal://`, turned into https, for calendars).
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
    let url = Url::parse(&fixed).map_err(|_| coded("url.bad", "invalid address"))?;
    if url.scheme() != "https" {
        return Err(coded(
            "url.bad_scheme",
            "the address must start with https:// or webcal://",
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
                return Err(coded("url.local_refused", "local address refused"));
            }
        }
        Some(url::Host::Ipv4(ip)) if !public(IpAddr::V4(ip)) => {
            return Err(coded("url.local_refused", "local address refused"))
        }
        Some(url::Host::Ipv6(ip)) if !public(IpAddr::V6(ip)) => {
            return Err(coded("url.local_refused", "local address refused"))
        }
        Some(_) => {}
        None => return Err(coded("url.bad", "invalid address")),
    }
    Ok(url)
}

/// Whether an address is on the internet (not loopback, private, link-local or CGNAT).
pub fn public(ip: IpAddr) -> bool {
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
