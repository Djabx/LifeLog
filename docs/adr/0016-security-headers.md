# 0016. The server sets the security headers

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-4 (`audit/security.md`)

## Context

Only the uploaded files carried a policy (`sandbox`, `nosniff`). The app and the API had no `Content-Security-Policy`, no framing protection, no referrer policy and no HSTS, and nothing said the reverse proxy should add them. The app has no `{@html`, so XSS is unlikely today, but a policy limits the damage of the next mistake and stops clickjacking.

## Decision

A middleware on the whole router sets, only where a handler did not already set the header:

- `Content-Security-Policy`: `default-src 'self'`; `script-src 'self' 'wasm-unsafe-eval'` (the SQLite WebAssembly module); `style-src 'self' 'unsafe-inline'` (Svelte sets some `style` attributes); `img-src 'self' data: blob:`; `connect-src 'self'`; `worker-src 'self' blob:`; `manifest-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- `Strict-Transport-Security: max-age=31536000` when `public_url` is https (never on plain http, which would be ignored or harmful behind a LAN proxy).

## Options considered

- Leave it to the reverse proxy: every deployment would have to know the right policy and get it wrong differently; the policy depends on what the app loads, so it belongs with the app.
- A strict `style-src` with nonces: Svelte's style attributes make it impractical; scripts, which matter most, are strict.
- `includeSubDomains` / `preload` in HSTS: a decision for the domain's owner, so the proxy may add it.

## How

`server/src/lib.rs` (`security_headers`, `CONTENT_SECURITY_POLICY`), tests in `server/tests/api.rs` (page, API and error answers, https and http) and `server/tests/attachments.rs` (a file keeps `sandbox`). Checked in a real browser: the built app loads, the database worker starts and screens render with no violation in the console. `docs/SPEC.md` (deployment).

## Consequences

The app can no longer load anything from another origin (it does not). A new feature that needs one (an external map, say) has to widen the policy here on purpose.

## Progress

- [x] middleware, tests, browser check, docs
