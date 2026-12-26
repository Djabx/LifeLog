# 0074. Events of a merged tile are looked up per batch

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-22`, [ADR 0002](0002-memory-bounded-sync-and-tile-screens.md), [ADR 0063](0063-events-of-a-merged-tile-are-recognised.md), [ADR 0066](0066-app-imports-follow-the-common-rules.md)

## Context

An event that came with a merged tile keeps its old id, so importers also look for it by its source (ADR 0066). `finderBySource` put the source of every event of the tile in a map, for each call of an importer. The memory of the worker followed the size of the tile, against ADR 0002, and Lichess on the device calls its importer for each piece the network brings, sometimes one game: a first reading scanned the growing tile again and again.

## Decision

An importer gives the `uid`s of its batch, and SQL keeps only the events that carry one of them. The Lichess reader groups its lines in batches of 100.

## Options considered

- An index on the `uid` in the source: one more index on every device, to serve imports only. A scan per batch is enough.
- Keep the map from one call to the next: it still grows with the tile, and a sync in between makes it wrong.

## How

`finderBySource(store, tileId, path, uids)` in `app/src/lib/db/moved.ts`, `BATCH` in `connectors/lichess/app/io.ts`. If the network cuts, what arrived is still imported.

## Consequences

Memory is bounded by the batch. The progress of a Lichess reading moves by 100 games, every few seconds.

## Progress

- [x] Lookup by batch, fixed batches, tests ([#420](https://github.com/Djabx/lifelog/pull/420))
