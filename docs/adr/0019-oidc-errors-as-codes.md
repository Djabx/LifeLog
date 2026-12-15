# 0019. A failed OIDC sign-in comes back as a code, not a message

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-7 (`audit/security.md`)

## Context

When the OIDC callback failed it redirected to `/#/settings?auth_error=<text>` with the error's whole text (discovery errors with the provider's address, the token exchange answer, the verification failure). That text lands in the browser history and in proxy logs, and the app printed whatever the link said, so a crafted link could also show any sentence inside the app's warning banner.

## Decision

- The callback redirects with a code only: `oidc.denied`, `oidc.incomplete`, `oidc.expired`, `oidc.other_browser`, `oidc.no_account`, or `oidc.failed` for everything else. The detail is logged (`tracing::warn!`).
- The app maps the known codes to translated sentences (`sync.authError.*`, English and French) and shows a generic « sign-in failed » for any other value, so it never prints text taken from the link.

## Options considered

- Keep the text but strip the sensitive parts: fragile, and a free-text parameter stays a spoofing vector.
- Store the error server-side and redirect with an id: needs state for no gain over a fixed set of codes.

## How

`server/src/auth/oidc.rs`, `app/src/ui/components/SignIn.svelte`, `en.ts`/`fr.ts`, tests on both sides (each code on the server; the app's known code and an unknown text).

## Consequences

Users get a sentence they can act on instead of a technical message; the operator reads the cause in the log. An older app opening a new server's redirect shows the raw code, which is harmless.

## Progress

- [x] codes, log, app mapping, tests, docs
