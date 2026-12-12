//! HTTPS servers on 127.0.0.1 under public-looking names (`*.example.org`), for the calendar
//! tests: the server only reads calendars over https from public hosts, and the state's HTTP
//! client is told where these names are and to trust their certificate.

use axum::Router;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::rustls;
use tokio_rustls::server::TlsStream;
use tokio_rustls::TlsAcceptor;

pub const HOSTS: [&str; 7] = [
    "cal.example.org",
    "dav.example.org",
    "git.example.org",
    "lab.example.org",
    "ghe.example.org",
    "lichess.example.org",
    "api.steampowered.com",
];

struct TlsListener {
    tcp: TcpListener,
    tls: TlsAcceptor,
}

impl axum::serve::Listener for TlsListener {
    type Io = TlsStream<TcpStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let Ok((tcp, addr)) = self.tcp.accept().await else {
                continue;
            };
            if let Ok(tls) = self.tls.accept(tcp).await {
                return (tls, addr);
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.tcp.local_addr()
    }
}

pub struct Server {
    pub port: u16,
    /// Trusts the server and finds it under every name of `HOSTS`.
    pub http: reqwest::Client,
}

impl Server {
    pub async fn start(app: Router) -> Server {
        let cert = rcgen::generate_simple_self_signed(HOSTS.map(String::from).to_vec()).unwrap();
        let der = cert.cert.der().clone();
        let key =
            rustls::pki_types::PrivateKeyDer::try_from(cert.signing_key.serialize_der()).unwrap();
        // The ring provider is deprecated for lacking post-quantum algorithms, which a test
        // certificate does not need.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![der.clone()], key)
            .unwrap();
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let listener = TlsListener {
            tcp,
            tls: TlsAcceptor::from(Arc::new(config)),
        };
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut http = reqwest::Client::builder()
            .no_proxy()
            .add_root_certificate(reqwest::Certificate::from_der(&der).unwrap());
        for h in HOSTS {
            http = http.resolve(h, addr);
        }
        Server {
            port: addr.port(),
            http: http.build().unwrap(),
        }
    }

    pub fn url(&self, host: &str, path: &str) -> String {
        format!("https://{host}:{}{path}", self.port)
    }
}
