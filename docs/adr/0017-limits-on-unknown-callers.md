# 0017. Limits on callers that are not signed in

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-5 (`audit/security.md`)

## Context

Rate limits only protected signed-in calls (per user or token). The passkey and OIDC endpoints and `/hooks` with an unknown token had none, so an anonymous caller could flood the OIDC discovery fetch, the token lookups in the database, and the in-memory challenge tables, which on reaching 10,000 entries were emptied, evicting everyone's pending sign-in. The server did not know the caller's address at all (no `ConnectInfo`, and behind a reverse proxy the peer is the proxy).

## Decision

- The server learns the peer address (`into_make_service_with_connect_info`). `client_ip` returns it, or, when the peer is a trusted proxy (`trusted_proxies`, default loopback), the last `X-Forwarded-For` entry that is not itself a trusted proxy. A forged header from anyone else, or a forged first entry, changes nothing.
- `/auth/*`: 30 calls a minute per address (`limit_sign_in`).
- `/hooks`: failed calls (404/401, an unknown token) count per address, 20 a minute, then `429` (`limit_hook_misses`). Good calls are not counted, so a busy home-automation hub is not slowed; their per-token quota (60) stays.
- The `Ephemeral` stores and the `RateLimiter` table drop their oldest entry when full instead of `clear()`.

## Options considered

- Trust `X-Forwarded-For` always: trivially spoofable, so the limit would protect nothing.
- Use the peer address only: behind the usual reverse proxy every caller shares one bucket, so one attacker could lock everyone out of signing in.
- A global limit for sign-in: same lock-out problem, rejected.
- A `tower_governor`-style crate: more dependency than this small counter needs.

## How

`server/src/auth/mod.rs`, `config.rs`, `lib.rs`, `main.rs`, `nix/module.nix` (`trustedProxies`), `docs/SPEC.md`. Tests: `server/tests/limits.rs` (per address, forwarded header trusted or not, configured proxies, bad address, hooks misses vs good calls) and unit tests of the bounded tables.

## Consequences

A proxy that is not on the machine must be listed in `trusted_proxies`, else all callers share its address (the limits are generous enough for a household, but it is worth setting). Limits are per process and in memory, as the others.

## Progress

- [x] client address, limits, bounded tables, option, tests, docs
