# 0014. An OIDC sign-in is tied to the browser that started it

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-2 (`audit/security.md`)

## Context

`/auth/oidc/<provider>/start` kept the `state` (with the PKCE verifier and nonce) in server memory only. The callback accepted any request that carried a known `state`, so an attacker could start a flow, stop before the callback, and get a victim to open the callback link: the victim's browser would be signed in as the attacker (login CSRF), or, if the victim was signed in, link the attacker's identity to the victim's account.

## Decision

`start` also sets a short-lived cookie `lifelog_oidc` holding the `state` (`HttpOnly`, `SameSite=Lax`, `Secure` on https, path `/auth/oidc`, 10 minutes). The callback requires the cookie to equal the `state` of the query, before the pending flow is looked at (a wrong browser does not consume the real one), and always removes the cookie.

## Options considered

- Binding the flow to the session cookie: does not work for anonymous sign-in.
- `SameSite=Strict` cookie: the browser would not send it on the redirect back from the provider.
- Using the OIDC `nonce` alone: it is already checked, but in the ID token, after the code exchange, and it does not tie the browser.

## How

`server/src/auth/oidc.rs`; test client of the integration tests keeps several cookies; tests cover a callback without the cookie, with another value, and the real browser still finishing afterwards. `docs/SPEC.md` (sign-in section).

## Consequences

Opening the callback in another browser (for example a link started on a phone and finished on a computer) now fails with a clear message and the user starts again. No data change.

## Progress

- [x] cookie, check, tests, docs
