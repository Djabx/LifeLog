//! A fake OpenID Connect provider on 127.0.0.1: discovery, keys, token and userinfo endpoints.
//! The test reads the nonce from the redirect to the provider, and says who signs in.

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use openidconnect::core::{
    CoreIdToken, CoreIdTokenClaims, CoreJsonWebKeySet, CoreJwsSigningAlgorithm,
    CoreRsaPrivateSigningKey,
};
use openidconnect::{
    Audience, EmptyAdditionalClaims, EndUserEmail, EndUserName, EndUserUsername, IssuerUrl,
    JsonWebKeyId, Nonce, PrivateSigningKey, StandardClaims, SubjectIdentifier,
};
use rsa::pkcs1::EncodeRsaPrivateKey;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone, Default)]
pub struct Login {
    pub subject: String,
    /// In the ID token.
    pub name: Option<String>,
    pub email: Option<String>,
    /// Only in the userinfo answer.
    pub info_name: Option<String>,
    pub info_email: Option<String>,
    pub username: Option<String>,
    /// The token endpoint refuses the code.
    pub refuse: bool,
    /// The ID token carries another nonce than the one asked.
    pub wrong_nonce: bool,
    /// No ID token in the token answer.
    pub no_id_token: bool,
}

#[derive(Default)]
struct Shared {
    nonce: String,
    login: Login,
    /// The userinfo endpoint answers an error.
    userinfo_down: bool,
}

pub struct Provider {
    pub issuer: String,
    shared: Arc<Mutex<Shared>>,
}

/// One RSA key for all the tests (generating one takes a while in a debug build).
fn pem() -> &'static str {
    static PEM: OnceLock<String> = OnceLock::new();
    PEM.get_or_init(|| {
        let key = rsa::RsaPrivateKey::new(&mut rand08::thread_rng(), 2048).unwrap();
        key.to_pkcs1_pem(Default::default()).unwrap().to_string()
    })
}

fn signing_key() -> CoreRsaPrivateSigningKey {
    CoreRsaPrivateSigningKey::from_pem(pem(), Some(JsonWebKeyId::new("k1".into()))).unwrap()
}

#[derive(Clone)]
struct Ctx {
    issuer: String,
    shared: Arc<Mutex<Shared>>,
}

async fn discovery(State(c): State<Ctx>) -> Json<Value> {
    let i = &c.issuer;
    Json(json!({
        "issuer": i,
        "authorization_endpoint": format!("{i}/authorize"),
        "token_endpoint": format!("{i}/token"),
        "userinfo_endpoint": format!("{i}/userinfo"),
        "jwks_uri": format!("{i}/jwks"),
        "response_types_supported": ["code"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["RS256"],
    }))
}

async fn jwks() -> Json<CoreJsonWebKeySet> {
    Json(CoreJsonWebKeySet::new(vec![
        signing_key().as_verification_key()
    ]))
}

async fn token(State(c): State<Ctx>) -> (axum::http::StatusCode, Json<Value>) {
    let (login, nonce) = {
        let s = c.shared.lock().unwrap();
        (s.login.clone(), s.nonce.clone())
    };
    if login.refuse {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_grant" })),
        );
    }
    let now = chrono::Utc::now();
    let claims = CoreIdTokenClaims::new(
        IssuerUrl::new(c.issuer.clone()).unwrap(),
        vec![Audience::new("lifelog".into())],
        now + chrono::Duration::hours(1),
        now,
        StandardClaims::new(SubjectIdentifier::new(login.subject.clone()))
            .set_email(login.email.clone().map(EndUserEmail::new))
            .set_name(login.name.clone().map(|n| EndUserName::new(n).into()))
            .set_preferred_username(login.username.clone().map(EndUserUsername::new)),
        EmptyAdditionalClaims {},
    )
    .set_nonce(Some(Nonce::new(if login.wrong_nonce {
        "other".into()
    } else {
        nonce
    })));
    let id = CoreIdToken::new(
        claims,
        &signing_key(),
        CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256,
        None,
        None,
    )
    .unwrap();
    let mut body = json!({ "access_token": "at", "token_type": "bearer", "expires_in": 3600 });
    if !login.no_id_token {
        body["id_token"] = json!(id.to_string());
    }
    (axum::http::StatusCode::OK, Json(body))
}

async fn userinfo(State(c): State<Ctx>) -> (axum::http::StatusCode, Json<Value>) {
    let s = c.shared.lock().unwrap();
    if s.userinfo_down {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({})),
        );
    }
    let l = &s.login;
    (
        axum::http::StatusCode::OK,
        Json(json!({ "sub": l.subject, "email": l.info_email, "name": l.info_name })),
    )
}

impl Provider {
    pub async fn start() -> Provider {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("http://{}", listener.local_addr().unwrap());
        let shared = Arc::new(Mutex::new(Shared::default()));
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/jwks", get(jwks))
            .route("/token", post(token))
            .route("/userinfo", get(userinfo))
            .with_state(Ctx {
                issuer: issuer.clone(),
                shared: shared.clone(),
            });
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Provider { issuer, shared }
    }

    /// Who signs in next, and with which nonce (read from the redirect to the provider).
    pub fn next(&self, authorize_url: &str, login: Login) -> String {
        let url = url::Url::parse(authorize_url).unwrap();
        let q = |k: &str| {
            url.query_pairs()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.into_owned())
                .unwrap()
        };
        let mut s = self.shared.lock().unwrap();
        s.nonce = q("nonce");
        s.login = login;
        q("state")
    }

    pub fn userinfo_down(&self, down: bool) {
        self.shared.lock().unwrap().userinfo_down = down;
    }
}
