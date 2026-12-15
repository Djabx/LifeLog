//! Sign-in through OpenID Connect, with as many providers as configured.

use super::{may_register, optional_user, session_cookie};
use crate::error::{AppError, Coded};
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::response::Redirect;
use axum_extra::extract::cookie::{Cookie, SameSite};
use axum_extra::extract::CookieJar;
use openidconnect::core::{
    CoreAuthenticationFlow, CoreClient, CoreProviderMetadata, CoreUserInfoClaims,
};
use openidconnect::{
    AuthorizationCode, ClientId, ClientSecret, CsrfToken, IssuerUrl, Nonce, OAuth2TokenResponse,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse,
};
use serde::Deserialize;
use std::collections::HashMap;
use tokio::sync::Mutex;

pub struct Pending {
    provider: String,
    verifier: PkceCodeVerifier,
    nonce: Nonce,
    link_user: Option<String>,
}

#[derive(Default)]
pub struct MetadataCache(Mutex<HashMap<String, CoreProviderMetadata>>);

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("client HTTP")
}

fn redirect_url(state: &AppState) -> String {
    let mut u = state.config.public_url.clone();
    u.set_path("/auth/oidc/callback");
    u.set_query(None);
    u.to_string()
}

async fn metadata(state: &AppState, provider: &str) -> Result<CoreProviderMetadata, AppError> {
    let mut cache = state.oidc_metadata.0.lock().await;
    if let Some(m) = cache.get(provider) {
        return Ok(m.clone());
    }
    let cfg = state.config.oidc.get(provider).ok_or(AppError::NotFound)?;
    let issuer =
        IssuerUrl::new(cfg.issuer.clone()).map_err(|e| AppError::Internal(e.to_string()))?;
    let m = CoreProviderMetadata::discover_async(issuer, &http())
        .await
        .map_err(|e| AppError::Internal(format!("OIDC discovery of {provider}: {e}")))?;
    cache.insert(provider.to_string(), m.clone());
    Ok(m)
}

/// Name of the cookie that ties a sign-in to the browser that started it (login CSRF).
const STATE_COOKIE: &str = "lifelog_oidc";

fn state_cookie(state: &AppState, value: String) -> Cookie<'static> {
    // Lax: the provider sends the browser back with a top-level GET, which carries the cookie
    // (a cross-site form or image does not).
    Cookie::build((STATE_COOKIE, value))
        .path("/auth/oidc")
        .http_only(true)
        .secure(state.config.secure_cookies())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::minutes(10))
        .build()
}

/// Redirects to the provider. If the user is signed in, the identity will be linked to their account.
pub async fn start(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(provider): Path<String>,
) -> Result<(CookieJar, Redirect), AppError> {
    let cfg = state
        .config
        .oidc
        .get(&provider)
        .ok_or(AppError::NotFound)?
        .clone();
    let meta = metadata(&state, &provider).await?;
    let client = CoreClient::from_provider_metadata(
        meta,
        ClientId::new(cfg.client_id.clone()),
        cfg.client_secret.clone().map(ClientSecret::new),
    )
    .set_redirect_uri(
        RedirectUrl::new(redirect_url(&state)).map_err(|e| AppError::Internal(e.to_string()))?,
    );
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let mut req = client.authorize_url(
        CoreAuthenticationFlow::AuthorizationCode,
        CsrfToken::new_random,
        Nonce::new_random,
    );
    for s in cfg.scopes.iter().filter(|s| s.as_str() != "openid") {
        req = req.add_scope(Scope::new(s.clone()));
    }
    let (url, csrf, nonce) = req.set_pkce_challenge(challenge).url();
    let link_user = optional_user(&state, &jar).await?;
    let cookie = state_cookie(&state, csrf.secret().clone());
    state.oidc_pending.put(
        csrf.secret().clone(),
        Pending {
            provider,
            verifier,
            nonce,
            link_user,
        },
    );
    Ok((jar.add(cookie), Redirect::to(url.as_str())))
}

#[derive(Deserialize)]
pub struct Callback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

pub async fn callback(
    State(state): State<AppState>,
    jar: CookieJar,
    Query(q): Query<Callback>,
) -> (CookieJar, Redirect) {
    let bound = jar.get(STATE_COOKIE).map(|c| c.value().to_string());
    // The cookie is single-use, whatever the outcome.
    let jar = jar.remove(Cookie::build(STATE_COOKIE).path("/auth/oidc"));
    match finish(&state, &q, bound.as_deref()).await {
        Ok(Some(user_id)) => match state.db.create_session(&user_id).await {
            Ok(token) => (
                jar.add(session_cookie(&state, token)),
                Redirect::to("/#/settings"),
            ),
            Err(e) => {
                tracing::warn!("OIDC session: {e}");
                (jar, error_redirect("oidc.failed"))
            }
        },
        Ok(None) => (jar, Redirect::to("/#/settings")),
        Err(e) => {
            // The detail (provider and discovery errors) goes to the log, never into a URL.
            tracing::warn!("OIDC failure: {e}");
            let code = match &e {
                AppError::Coded(c) if c.code.starts_with("oidc.") => c.code,
                _ => "oidc.failed",
            };
            (jar, error_redirect(code))
        }
    }
}

/// Sends the browser back to the app with a short code (`oidc.denied`, `oidc.expired`…) that the
/// app turns into a sentence in its language.
fn error_redirect(code: &str) -> Redirect {
    Redirect::to(&format!("/#/settings?auth_error={code}"))
}

/// Returns the user to sign in (or None if the identity was only linked).
async fn finish(
    state: &AppState,
    q: &Callback,
    bound: Option<&str>,
) -> Result<Option<String>, AppError> {
    if let Some(e) = &q.error {
        tracing::info!("OIDC provider refused the sign-in: {e}");
        return Err(Coded::new("oidc.denied", "refused by the provider").into());
    }
    let (Some(code), Some(csrf)) = (&q.code, &q.state) else {
        return Err(Coded::new("oidc.incomplete", "incomplete answer").into());
    };
    // Only the browser that started the flow may finish it: without this, a victim who opens a
    // callback link prepared by an attacker would be signed in as the attacker.
    if bound != Some(csrf.as_str()) {
        return Err(Coded::new(
            "oidc.other_browser",
            "this sign-in was not started in this browser",
        )
        .into());
    }
    let pending = state
        .oidc_pending
        .take(csrf)
        .ok_or_else(|| AppError::Coded(Coded::new("oidc.expired", "sign-in session expired")))?;
    let cfg = state
        .config
        .oidc
        .get(&pending.provider)
        .ok_or(AppError::NotFound)?
        .clone();
    let meta = metadata(state, &pending.provider).await?;
    let client = CoreClient::from_provider_metadata(
        meta,
        ClientId::new(cfg.client_id.clone()),
        cfg.client_secret.clone().map(ClientSecret::new),
    )
    .set_redirect_uri(
        RedirectUrl::new(redirect_url(state)).map_err(|e| AppError::Internal(e.to_string()))?,
    );
    let token = client
        .exchange_code(AuthorizationCode::new(code.clone()))
        .map_err(|e| AppError::Internal(e.to_string()))?
        .set_pkce_verifier(pending.verifier)
        .request_async(&http())
        .await
        .map_err(|e| AppError::BadRequest(format!("code exchange: {e}")))?;
    let id_token = token
        .id_token()
        .ok_or_else(|| AppError::BadRequest("no ID token".into()))?;
    let claims = id_token
        .claims(&client.id_token_verifier(), &pending.nonce)
        .map_err(|e| AppError::BadRequest(format!("invalid ID token: {e}")))?;
    let subject = claims.subject().to_string();
    let mut email = claims.email().map(|e| e.to_string());
    let mut name = claims
        .name()
        .and_then(|n| n.get(None))
        .map(|n| n.to_string())
        .or_else(|| claims.preferred_username().map(|u| u.to_string()));
    // Some providers (Authelia by default) only put the name and e-mail in
    // the userinfo response, not in the identity token.
    if name.is_none() || email.is_none() {
        match client.user_info(token.access_token().clone(), Some(claims.subject().clone())) {
            Ok(req) => match async {
                let http = http();
                let info: Result<CoreUserInfoClaims, _> = req.request_async(&http).await;
                info
            }
            .await
            {
                Ok(info) => {
                    email = email.or_else(|| info.email().map(|e| e.to_string()));
                    name = name
                        .or_else(|| info.name().and_then(|n| n.get(None)).map(|n| n.to_string()))
                        .or_else(|| info.preferred_username().map(|u| u.to_string()));
                }
                Err(e) => tracing::warn!("userinfo OIDC : {e}"),
            },
            Err(e) => tracing::debug!("no OIDC userinfo: {e}"),
        }
    }
    let name = name.or(email.clone());
    let provider = pending.provider;

    if let Some((uid, _)) = state.db.find_identity(&provider, &subject).await? {
        // Completes the profile of accounts created before the name was known.
        state
            .db
            .fill_profile(&uid, &provider, &subject, name.as_deref(), email.as_deref())
            .await?;
        return Ok(Some(uid));
    }
    if let Some(uid) = pending.link_user {
        state
            .db
            .add_identity(&uid, "oidc", &provider, &subject, email.as_deref(), None)
            .await?;
        return Ok(None);
    }
    if !may_register(state, Some(&provider)) {
        return Err(Coded::new(
            "oidc.no_account",
            "no LifeLog account is linked to this identity",
        )
        .into());
    }
    let user = state.db.create_user(name.as_deref()).await?;
    state
        .db
        .add_identity(
            &user.id,
            "oidc",
            &provider,
            &subject,
            email.as_deref(),
            None,
        )
        .await?;
    Ok(Some(user.id))
}
