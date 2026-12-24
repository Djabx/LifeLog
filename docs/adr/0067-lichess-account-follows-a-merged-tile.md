# 0067. The Lichess account of a device follows a merged tile

- Status: implemented
- Date: 2026-12-24
- Related: [ADR 0066](0066-app-imports-follow-the-common-rules.md)

## Context

Without a server, the app reads Lichess itself. The account is kept in the browser's local storage, with the id of the tile that each kind (games, puzzles) goes to. Merging that tile into another one trashes it, so the next reading found no tile and made a new one. With a server there is no such problem: the merge moves the links.

## Decision

When tiles are merged, the Lichess connector writes in the meta table where each one went and which field took each of its measures (`lichess.merged`). The account keeps the id of its own tile; a reading whose tile is gone follows these notes, over several merges if needed, and writes each measure in the field that took it, converted to its unit. When no tile is left at the end, a new one is made, as before.

## Options considered

- Rewrite the account when tiles are merged: the merge runs in the worker, which has no access to local storage, and undoing the merge would need the reverse.
- Look for the tile that holds the old events: it does not say which field took which measure.

## How

`onMerge` and `mergeMeta` in `connectors/lichess/app/import.ts` (the hooks Apple Health already uses), `followTile` in `account.ts`. Undoing a merge now also empties a note that the merge itself created. An account whose tile is back uses it again. Event ids are still made from the account's own tile, so what was trashed or erased before the merge stays out.

## Consequences

Merges made before this version left no note: the next reading still makes a new tile. The meta table is not synced, so a merge made on another device is not followed either. A note stays when the merged tile is taken out of the trash by hand: if that tile is then deleted, the reading goes to the tile it was merged into.

## Progress

- [x] Reading, "open" button, undo
- [x] Tests and docs ([#405](https://github.com/Djabx/lifelog/pull/405))
