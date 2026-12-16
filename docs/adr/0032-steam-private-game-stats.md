# 0032. A Steam game whose stats are private is left aside, not an error

- Status: implemented
- Date: 2026-12-16
- Related: ADR 0011, ADR 0026, thread "Corriger l'erreur Steam « requête refusée »"

## Context

With the profile and game details public, the account still showed `steam.denied (403) {"playerstats":{"error":"Profile is not public"}}`. Steam answers that for `GetPlayerAchievements` on games whose own stats are private (or unowned/free games), whatever the profile settings. Three of them in a row ended the pass and flagged the account, and the error was shown on every stream of the account, the time played included although it reads no per-game endpoint.

## Decision

- A 403 saying "not public" is not retried (asking again changes nothing).
- Per game: the game is left aside quietly (marked seen at its last play time, asked again once played) and the others go on.
- If every game of a pass answers so, or `GetOwnedGames` does, the account says `steam.private` (profile or game details really private).

## How

`connectors/steam/server/mod.rs` (`says_not_public`, `call`, `owned_games`, `read_achievements`), test `a_game_with_private_stats_is_left_aside_without_an_error`, `docs/SPEC.md`.

## Progress

- [x] implemented
