//! Reaching the internet on a user's behalf: the HTTP client of the connectors, and the check
//! that an address a user typed is a public https one (calendars, forges, Lichess, and the
//! outgoing webhooks' resolved addresses).

use crate::error::coded;
use anyhow::Result;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use url::Url;

/// The connectors' client: every redirect hop is checked like the first address, and names are
/// resolved by [`PublicResolver`], so the server only connects to public addresses.
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("LifeLog/", env!("CARGO_PKG_VERSION")))
        .redirect(redirect_policy())
        .dns_resolver(Arc::new(PublicResolver))
        .build()
        .expect("HTTP client")
}

/// Follows at most five redirects, each to an address `check_url` accepts.
pub fn redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        match check_url(attempt.url().as_str()) {
            Ok(_) => attempt.follow(),
            Err(e) => attempt.error(e),
        }
    })
}

/// A DNS resolver that keeps the public addresses only. The connection is made to what was
/// checked here, so a name cannot change its answer between check and connect (rebinding).
pub struct PublicResolver;

impl reqwest::dns::Resolve for PublicResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let found = tokio::net::lookup_host((name.as_str(), 0)).await?;
            let kept: Vec<_> = found.filter(|a| public(a.ip())).collect();
            if kept.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "local address refused",
                ))
                    as Box<dyn std::error::Error + Send + Sync>);
            }
            Ok(Box::new(kept.into_iter()) as reqwest::dns::Addrs)
        })
    }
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

/// Whether an address is on the internet (not loopback, private, link-local, CGNAT, multicast,
/// reserved or documentation; IPv6 forms that carry an IPv4 address are judged by that address).
pub fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_broadcast()
                || v.is_multicast()
                || v.is_documentation()
                || o[0] == 0
                || o[0] >= 240
                || o[0] == 100 && (64..128).contains(&o[1])
                || o[0] == 192 && o[1] == 0 && o[2] == 0
                || o[0] == 198 && (18..20).contains(&o[1]))
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return public(IpAddr::V4(v4));
            }
            let s = v.segments();
            // NAT64 (64:ff9b::/96) carries an IPv4 address in its last 32 bits.
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                let [a, b] = [s[6].to_be_bytes(), s[7].to_be_bytes()];
                return public(IpAddr::V4(std::net::Ipv4Addr::new(a[0], a[1], b[0], b[1])));
            }
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] == 0x2001 && s[1] == 0x0db8))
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

    #[test]
    fn ranges() {
        let no = |s: &str| assert!(!public(s.parse().unwrap()), "{s}");
        let yes = |s: &str| assert!(public(s.parse().unwrap()), "{s}");
        for s in [
            "127.0.0.1",
            "10.1.2.3",
            "169.254.169.254",
            "172.16.0.1",
            "192.168.0.1",
            "0.1.2.3",
            "100.64.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "198.18.0.1",
            "192.0.0.1",
            "192.0.2.1",
            "::1",
            "::",
            "fe80::1",
            "fd00::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "64:ff9b::7f00:1",
            "64:ff9b::a9fe:a9fe",
        ] {
            no(s);
        }
        for s in [
            "8.8.8.8",
            "1.1.1.1",
            "2606:4700::1111",
            "::ffff:8.8.8.8",
            "64:ff9b::808:808",
        ] {
            yes(s);
        }
    }

    /// A server that answers every request with a redirect to `to`.
    async fn redirecting(to: &'static str) -> std::net::SocketAddr {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let (mut c, _) = l.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = c.read(&mut buf).await;
                let r = format!(
                    "HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = c.write_all(r.as_bytes()).await;
            }
        });
        addr
    }

    #[tokio::test]
    async fn redirects_to_local_or_plain_addresses_are_refused() {
        let http = reqwest::Client::builder()
            .redirect(redirect_policy())
            .build()
            .unwrap();
        for to in [
            "http://169.254.169.254/latest/meta-data",
            "https://127.0.0.1/x",
            "https://localhost/x",
            "https://[::ffff:10.0.0.1]/x",
        ] {
            let addr = redirecting(to).await;
            let err = http
                .get(format!("http://{addr}/"))
                .send()
                .await
                .unwrap_err();
            assert!(err.is_redirect(), "{to}: {err}");
        }
    }

    #[tokio::test]
    async fn resolver_refuses_names_that_resolve_locally() {
        use reqwest::dns::Resolve;
        let name: reqwest::dns::Name = "localhost".parse().unwrap();
        assert!(PublicResolver.resolve(name).await.is_err());
    }
}
