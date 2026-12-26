# 0077. Events that reach a merged tile late follow it

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-25`, [ADR 0069](0069-a-reading-follows-changes-of-its-link.md), [ADR 0076](0076-links-of-a-merge-made-offline.md)

## Context

A source goes on filling a merged tile until the server hears of the merge. When it finds such events, the server makes the link start over, so that the next reading brings them to the kept tile. But the whole history is then read under the ids of the kept tile, and what the person had deleted in the merged one, or the merge had set aside as a duplicate, comes back. With merges made offline (ADR 0076) this would be common.

## Decision

The device moves the late events itself, because it knows where each measure goes. The note of the merge keeps this. At the next sync, after the push and the pull, the events found in a merged tile go to the kept one by the rules of the merge, are pushed, and only then is the server told to move the links. It finds nothing left behind, and the link keeps its cursor.

## Options considered

- Sync before every merge, as the audit suggested: useless offline, and it makes the person wait.
- On the server, skip what the merged tile holds in the trash or as erased: ids of erased events say nothing without the tile and the item they were made from, for each connector.
- Move the late events on the server: it does not know which field takes which measure.

## How

`moveLateEvents` and `moveEvents` in `app/src/lib/db/tile-merge.ts`, called by `carryLinks`. Undoing the merge takes the late events back too, which also closes a part of the limit noted on `ARCH-17`. The undo is done on the device at once, without waiting for a sync in progress. While the kept tile is in the trash, late events wait for it to be restored.

## Consequences

The restart of ADR 0069 stays as a safety net for what a reading in progress writes during the few moments between the pull and the move of the links; deleted events can still come back in that case only. Steam's minutes written between the last sync and the merge, which cannot be read twice, now follow as well.

## Progress

- [x] Late events moved, undone, tests ([#424](https://github.com/Djabx/lifelog/pull/424))
