# 0011. Steam errors name their cause and one bad game never fails the account

- Status: implemented
- Date: 2026-12-15
- Related: PRs #268, #269, #288 (thread "Corriger la clé Steam refusée")

## Context

The Steam account kept showing "Steam refused the API key", then "Steam answered with an error", on every tile of the account. Two causes were mixed:

- Every 401/403 was reported as a bad key, although Steam also answers 403 under load.
- One game (appid 219740) always answers 500 on `GetPlayerAchievements`. Any failing game made the whole reading fail, so all the links of the account were flagged, and the code of the failure was hidden by the app.

## Decision

- A 401/403/5xx is tried once more after a short pause. Only an answer whose text blames the key is `steam.bad_key`; any other refusal is the passing `steam.denied`.
- `steam.http` carries the HTTP code as an argument, shown by the app.
- A game that keeps answering 5xx is logged and left for the next round; the account only fails if every game of the pass does.

## Options considered

- Mark such a game as seen: rejected, a transient failure would lose its achievements until it is played again.
- Flag the account on any game failure (before): rejected, it hides a healthy reading behind one broken game.

## How

`connectors/steam/server/mod.rs` (`call`, `read_achievements`), i18n `serr.steam.*`, tests in `connectors/steam/server/tests/steam.rs`, `docs/SPEC.md`.

## Consequences

A permanently broken game is retried on each pass (one extra call plus the pause) and its achievements stay absent while Steam fails. A real key problem is still said, precisely.

## Progress

- [x] #268 passing 403 vs refused key
- [x] #269 HTTP code in the message
- [x] #288 per-game 5xx no longer fails the account
