# 0026. A denied Steam request says its HTTP code, Steam's words and what to check

- Status: implemented
- Date: 2026-12-16
- Related: ADR 0011, thread "Corriger l'erreur Steam « requête refusée »"

## Context

After ADR 0011 the account of Alex still showed "Steam denied the request: tried again later" on the time played and achievements streams, on every reading. The message hid what Steam answered (401 or 403, and its text), so neither the person nor the developer could tell a private profile or private game details from a throttled address. It is not linked to the private-hosts rule (ADR 0013/0023): that one gives a different, immediate error (`serr.why.private`), and the key is accepted since the account check passes.

## Decision

- `steam.denied` carries the HTTP status and a short plain-text excerpt of Steam's answer (tags removed, 120 characters, anything from `key=` on cut) as `status` and `detail`.
- The message tells the person to check that the profile and its "Game details" are public in Steam's privacy settings, the usual cause of a 403 that does not blame the key.
- The behaviour is unchanged: still one retry, never blocks the account.

## Options considered

- Treat every non-key 403 as `steam.private`: rejected, Steam also answers 403 under load and from throttled addresses, a wrong diagnosis would be worse than none.

## How

`connectors/steam/server/mod.rs` (`snippet`, `call`), i18n `serr.steam.denied`, test in `connectors/steam/server/tests/steam.rs`, `docs/SPEC.md`.

## Progress

- [x] error carries status and Steam's words, message names the privacy settings
