# 0033. A lone broken Steam game is not an outage, and `steam.http` names its status

- Status: implemented
- Date: 2026-12-17
- Related: ADR 0011, ADR 0032, thread "Corriger l'erreur Steam « requête refusée »"

## Context

After ADR 0032 (games with private stats are marked seen), the games still due in a pass were few: often only the game that always answers 500. "Every game of the pass answered 5xx" then became true with a single game and flagged the account on every reading, as "Steam answered with an error ({status})". That message was built without its `status` argument, so the app showed the raw placeholder.

## Decision

- A pass only counts as a Steam outage when at least 3 games were tried and all of them answered 5xx.
- That error carries the last 5xx `status`, like the other `steam.http` errors.

## How

`connectors/steam/server/mod.rs` (`MIN_GAMES_FOR_OUTAGE`, `read_achievements`), tests `steam_answering_5xx_for_every_game_is_said` and `a_lone_broken_game_left_in_a_pass_is_not_an_outage`, `docs/SPEC.md`.

## Progress

- [x] implemented
