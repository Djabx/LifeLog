//! Sign-in with passkeys: creating an account, adding a passkey, signing in, and the refusals.

mod common;

use axum::http::StatusCode;
use common::passkey::SoftPasskey;
use common::*;
use serde_json::json;

/// Creates an account with a passkey; returns the signed-in client.
async fn sign_up(state: &lifelog_server::AppState, pk: &mut SoftPasskey, name: &str) -> Client {
    let mut c = Client::anonymous(state);
    let start = c
        .send(
            "POST",
            "/auth/passkey/register/start",
            Some(json!({ "display_name": name })),
        )
        .await;
    assert_eq!(start.status, StatusCode::OK, "{}", start.json);
    let credential = pk.register(&start.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/register/finish",
            Some(json!({ "key": start.json["key"], "credential": credential, "label": "Phone" })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::OK, "{}", fin.json);
    c
}

async fn sign_in(state: &lifelog_server::AppState, pk: &mut SoftPasskey) -> (Client, Res) {
    let mut c = Client::anonymous(state);
    let start = c.send("POST", "/auth/passkey/login/start", None).await;
    assert_eq!(start.status, StatusCode::OK);
    let credential = pk.sign_in(&start.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/login/finish",
            Some(json!({ "key": start.json["key"], "credential": credential })),
        )
        .await;
    (c, fin)
}

#[tokio::test]
async fn passkey_account_lifecycle() {
    let state = state_with(|_| {}).await;
    let mut phone = SoftPasskey::new(1);
    let mut c = sign_up(&state, &mut phone, "  Alex  ").await;

    let me = c.send("GET", "/api/v1/me", None).await;
    assert_eq!(me.json["user"]["display_name"], "Alex");
    assert_eq!(me.json["identities"][0]["kind"], "passkey");
    assert_eq!(me.json["identities"][0]["label"], "Phone");

    // A second passkey on the same account, which skips the first one.
    let mut laptop = SoftPasskey::new(2);
    let start = c.send("POST", "/auth/passkey/register/start", None).await;
    let excluded = start.json["options"]["publicKey"]["excludeCredentials"]
        .as_array()
        .unwrap()
        .len();
    assert_eq!(excluded, 1);
    let cred = laptop.register(&start.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/register/finish",
            Some(json!({ "key": start.json["key"], "credential": cred })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::OK);
    let me = c.send("GET", "/api/v1/me", None).await;
    let ids = me.json["identities"].as_array().unwrap().clone();
    assert_eq!(ids.len(), 2);
    let user_id = me.json["user"]["id"].clone();

    // Sign out, then back in with each passkey (the counter goes up).
    assert_eq!(
        c.send("POST", "/auth/logout", None).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        c.send("GET", "/api/v1/me", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    for i in [0, 1, 0] {
        let pk = if i == 0 { &mut phone } else { &mut laptop };
        let (mut c, fin) = sign_in(&state, pk).await;
        assert_eq!(fin.status, StatusCode::OK, "{}", fin.json);
        assert_eq!(
            c.send("GET", "/api/v1/me", None).await.json["user"]["id"],
            user_id
        );
    }

    // Remove a sign-in method, never the last one.
    let (mut c, _) = sign_in(&state, &mut phone).await;
    let first = ids[0]["id"].as_str().unwrap();
    let second = ids[1]["id"].as_str().unwrap();
    assert_eq!(
        c.send("DELETE", &format!("/api/v1/identities/{second}"), None)
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        c.send("DELETE", &format!("/api/v1/identities/{first}"), None)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    let (_, fin) = sign_in(&state, &mut laptop).await;
    assert_eq!(fin.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn passkey_refusals() {
    let state = state_with(|_| {}).await;
    let mut pk = SoftPasskey::new(3);
    sign_up(&state, &mut pk, "").await;

    // The same passkey twice (same key, same credential id).
    let mut c = Client::anonymous(&state);
    let start = c.send("POST", "/auth/passkey/register/start", None).await;
    let cred = SoftPasskey::new(3).register(&start.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/register/finish",
            Some(json!({ "key": start.json["key"], "credential": cred })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::BAD_REQUEST);

    // An unknown or reused challenge.
    let fin = c
        .send(
            "POST",
            "/auth/passkey/register/finish",
            Some(json!({ "key": "nope", "credential": cred })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::BAD_REQUEST);
    let start = c.send("POST", "/auth/passkey/login/start", None).await;
    let signed = pk.sign_in(&start.json["options"]);
    let body = json!({ "key": start.json["key"], "credential": signed });
    assert_eq!(
        c.send("POST", "/auth/passkey/login/finish", Some(body.clone()))
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        c.send("POST", "/auth/passkey/login/finish", Some(body))
            .await
            .status,
        StatusCode::BAD_REQUEST
    );

    // A passkey the server never saw.
    let mut stranger = SoftPasskey::new(9);
    stranger.register(&json!({ "publicKey": { "rp": { "id": "lifelog.example.org" }, "user": { "id": "AAAAAAAAAAAAAAAAAAAAAA" }, "challenge": "x" } }));
    let (_, fin) = sign_in(&state, &mut stranger).await;
    assert_eq!(fin.status, StatusCode::UNAUTHORIZED);

    // A bad signature: answer another challenge.
    let mut c = Client::anonymous(&state);
    let a = c.send("POST", "/auth/passkey/login/start", None).await;
    let b = c.send("POST", "/auth/passkey/login/start", None).await;
    let signed = pk.sign_in(&b.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/login/finish",
            Some(json!({ "key": a.json["key"], "credential": signed })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::UNAUTHORIZED);

    // Adding a passkey to an account needs that account's session.
    let mut c = sign_up(&state, &mut SoftPasskey::new(4), "Sam").await;
    let start = c.send("POST", "/auth/passkey/register/start", None).await;
    c.send("POST", "/auth/logout", None).await;
    let cred = SoftPasskey::new(5).register(&start.json["options"]);
    let fin = c
        .send(
            "POST",
            "/auth/passkey/register/finish",
            Some(json!({ "key": start.json["key"], "credential": cred })),
        )
        .await;
    assert_eq!(fin.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn passkeys_closed() {
    let state = state_with(|f| f.auth.passkey.enabled = false).await;
    let mut c = Client::anonymous(&state);
    assert_eq!(
        c.send("POST", "/auth/passkey/register/start", None)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        c.send("POST", "/auth/passkey/login/start", None)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
    let health = c.send("GET", "/api/v1/health", None).await;
    assert_eq!(health.json["auth"]["passkey"], false);

    let state = state_with(|f| f.auth.passkey.allow_registration = false).await;
    let mut c = Client::anonymous(&state);
    assert_eq!(
        c.send("POST", "/auth/passkey/register/start", None)
            .await
            .status,
        StatusCode::FORBIDDEN
    );
}

// ---------- OpenID Connect ----------

use common::oidc::{Login, Provider};
use lifelog_server::config::OidcProvider;

async fn oidc_state(provider: &Provider, allow_registration: bool) -> lifelog_server::AppState {
    let issuer = provider.issuer.clone();
    state_with(move |f| {
        f.auth.oidc.insert(
            "fake".into(),
            OidcProvider {
                display_name: Some("Fake ID".into()),
                issuer,
                client_id: "lifelog".into(),
                client_secret: Some("s3cret".into()),
                client_secret_file: None,
                allow_registration,
                scopes: vec!["openid".into(), "email".into(), "profile".into()],
            },
        );
    })
    .await
}

/// Goes through the provider and back; returns where the app is sent.
async fn oidc_round(c: &mut Client, provider: &Provider, login: Login) -> String {
    let start = c.send("GET", "/auth/oidc/fake/start", None).await;
    assert_eq!(start.status, StatusCode::SEE_OTHER, "{}", start.json);
    let csrf = provider.next(start.location(), login);
    let back = c
        .send(
            "GET",
            &format!("/auth/oidc/callback?code=c0de&state={csrf}"),
            None,
        )
        .await;
    back.location().to_string()
}

#[tokio::test]
async fn oidc_callback_must_come_from_the_browser_that_started_it() {
    let provider = Provider::start().await;
    let state = oidc_state(&provider, true).await;
    // The attacker starts a flow and gets a valid callback link ...
    let mut attacker = Client::anonymous(&state);
    let start = attacker.send("GET", "/auth/oidc/fake/start", None).await;
    let cookie = start.headers["set-cookie"].to_str().unwrap().to_string();
    assert!(
        cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"),
        "{cookie}"
    );
    let csrf = provider.next(start.location(), login("attacker"));
    let link = format!("/auth/oidc/callback?code=c0de&state={csrf}");
    // ... the victim's browser has no such cookie (or another one): nothing is signed in.
    let mut victim = Client::anonymous(&state);
    let back = victim.send("GET", &link, None).await;
    assert!(
        back.location().contains("auth_error"),
        "{}",
        back.location()
    );
    assert!(victim.cookie.is_none());
    victim.cookie = Some("lifelog_oidc=other".into());
    let back = victim.send("GET", &link, None).await;
    assert!(
        back.location().contains("auth_error"),
        "{}",
        back.location()
    );
    assert!(!victim
        .cookie
        .as_deref()
        .unwrap_or("")
        .contains("lifelog_session"));
    // The flow was not consumed by those attempts: the real browser still finishes it.
    let back = attacker.send("GET", &link, None).await;
    assert!(
        !back.location().contains("auth_error"),
        "{}",
        back.location()
    );
    assert!(attacker
        .cookie
        .as_deref()
        .unwrap()
        .contains("lifelog_session"));
}

fn login(subject: &str) -> Login {
    Login {
        subject: subject.into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn oidc_sign_up_sign_in_and_link() {
    let provider = Provider::start().await;
    let state = oidc_state(&provider, true).await;
    let mut c = Client::anonymous(&state);
    let health = c.send("GET", "/api/v1/health", None).await;
    assert_eq!(
        health.json["auth"]["oidc"],
        json!([{ "id": "fake", "name": "Fake ID" }])
    );

    // A new account, named after the ID token.
    let to = oidc_round(
        &mut c,
        &provider,
        Login {
            name: Some("Alex".into()),
            email: Some("alex@example.org".into()),
            ..login("sub-1")
        },
    )
    .await;
    assert_eq!(to, "/#/settings");
    let me = c.send("GET", "/api/v1/me", None).await;
    assert_eq!(me.json["user"]["display_name"], "Alex");
    assert_eq!(me.json["identities"][0]["label"], "alex@example.org");
    let id = me.json["user"]["id"].clone();

    // Back later: the same account.
    let mut c2 = Client::anonymous(&state);
    oidc_round(&mut c2, &provider, login("sub-1")).await;
    assert_eq!(
        c2.send("GET", "/api/v1/me", None).await.json["user"]["id"],
        id
    );

    // Signed in, a second identity is linked to the account (no new session).
    let to = oidc_round(&mut c2, &provider, login("sub-2")).await;
    assert_eq!(to, "/#/settings");
    let me = c2.send("GET", "/api/v1/me", None).await;
    assert_eq!(me.json["identities"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn oidc_profile_from_userinfo() {
    let provider = Provider::start().await;
    let state = oidc_state(&provider, true).await;

    // Name and e-mail only in the userinfo answer.
    let mut c = Client::anonymous(&state);
    oidc_round(
        &mut c,
        &provider,
        Login {
            info_name: Some("Sam".into()),
            info_email: Some("sam@example.org".into()),
            ..login("s")
        },
    )
    .await;
    let me = c.send("GET", "/api/v1/me", None).await;
    assert_eq!(me.json["user"]["display_name"], "Sam");
    assert_eq!(me.json["identities"][0]["label"], "sam@example.org");

    // A username when there is no name; userinfo down is not fatal.
    provider.userinfo_down(true);
    let mut c = Client::anonymous(&state);
    oidc_round(
        &mut c,
        &provider,
        Login {
            username: Some("kim".into()),
            ..login("k")
        },
    )
    .await;
    assert_eq!(
        c.send("GET", "/api/v1/me", None).await.json["user"]["display_name"],
        "kim"
    );

    // An account created before its name was known gets it on the next sign-in.
    provider.userinfo_down(true);
    let mut c = Client::anonymous(&state);
    oidc_round(&mut c, &provider, login("anon")).await;
    assert!(c.send("GET", "/api/v1/me", None).await.json["user"]["display_name"].is_null());
    provider.userinfo_down(false);
    let mut c = Client::anonymous(&state);
    oidc_round(
        &mut c,
        &provider,
        Login {
            info_name: Some("Late".into()),
            info_email: Some("late@example.org".into()),
            ..login("anon")
        },
    )
    .await;
    let me = c.send("GET", "/api/v1/me", None).await;
    assert_eq!(me.json["user"]["display_name"], "Late");
    assert_eq!(me.json["identities"][0]["label"], "late@example.org");
}

#[tokio::test]
async fn oidc_refusals() {
    let provider = Provider::start().await;
    let state = oidc_state(&provider, false).await;
    let mut c = Client::anonymous(&state);
    let error = |to: &str| {
        url::form_urlencoded::parse(to.split_once('?').unwrap().1.as_bytes())
            .find(|(k, _)| k == "auth_error")
            .unwrap()
            .1
            .into_owned()
    };

    // This provider cannot create accounts.
    let to = oidc_round(&mut c, &provider, login("new")).await;
    assert!(error(&to).contains("no LifeLog account"), "{to}");

    // The provider said no, or the answer is incomplete or stale.
    let back = c
        .send("GET", "/auth/oidc/callback?error=access_denied", None)
        .await;
    assert!(error(back.location()).contains("access_denied"));
    let back = c.send("GET", "/auth/oidc/callback?code=x", None).await;
    assert!(error(back.location()).contains("incomplete"));
    let back = c
        .send("GET", "/auth/oidc/callback?code=x&state=unknown", None)
        .await;
    assert!(error(back.location()).contains("not started in this browser"));
    c.cookie = Some("lifelog_oidc=unknown".into());
    let back = c
        .send("GET", "/auth/oidc/callback?code=x&state=unknown", None)
        .await;
    assert!(error(back.location()).contains("expired"));

    // The code is refused, the token is not for this sign-in, or there is none.
    for bad in [
        Login {
            refuse: true,
            ..login("x")
        },
        Login {
            wrong_nonce: true,
            ..login("x")
        },
        Login {
            no_id_token: true,
            ..login("x")
        },
    ] {
        let to = oidc_round(&mut c, &provider, bad).await;
        assert!(to.contains("auth_error="), "{to}");
    }
    assert_eq!(
        c.send("GET", "/api/v1/me", None).await.status,
        StatusCode::UNAUTHORIZED
    );

    // Unknown provider; unreachable provider.
    assert_eq!(
        c.send("GET", "/auth/oidc/nope/start", None).await.status,
        StatusCode::NOT_FOUND
    );
    let gone = state_with(|f| {
        f.auth.oidc.insert(
            "gone".into(),
            OidcProvider {
                display_name: None,
                issuer: "http://127.0.0.1:9".into(),
                client_id: "x".into(),
                client_secret: None,
                client_secret_file: None,
                allow_registration: true,
                scopes: vec!["openid".into()],
            },
        );
    })
    .await;
    let res = Client::anonymous(&gone)
        .send("GET", "/auth/oidc/gone/start", None)
        .await;
    assert_eq!(res.status, StatusCode::INTERNAL_SERVER_ERROR);
}
