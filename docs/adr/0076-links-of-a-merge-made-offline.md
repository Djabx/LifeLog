# 0076. The links of a merge made offline follow later

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-24`, [ADR 0069](0069-a-reading-follows-changes-of-its-link.md)

## Context

Merging tiles is done on the device at once, then the server has to move the links of the merged tiles. When it could not be reached, or when the sync failed, only a short message said so and nothing tried again. The readers skip a link whose tile is in the trash, so the source stopped feeding anything, in silence.

## Decision

The merge writes a note in the same transaction (`pending_links` in the device's `meta`). Every sync tells the server the notes that wait, after the push and the pull and before the files (the merges made meanwhile are pushed first), and drops each one once the server answered. Undoing the merge drops its note.

## Options considered

- Refuse to merge without the server: blocks a local action, against the offline use of the app.
- Put the merge in the synced data, so that the server finds it by itself: a new table on both sides for a few notes that live a minute.

## How

`app/src/lib/db/pending-links.ts` and `carryLinks` in `app/src/lib/sync/client.ts`. When the kept tile was merged in its turn, the links go to the last one. A tile restored from the trash meanwhile keeps its links. A refusal (the kept tile is gone) drops the note; any other failure leaves it. While the kept tile is in the trash the note waits, since the tile may be restored.

## Consequences

The note stays on the device that merged: if it never syncs again, neither the merge nor its links reach the server. A device that never synced writes no note.

Two cases are not covered. When the merged tile is erased for good before the next sync (trash emptied, or more than 30 days offline), the server erases its links before it hears of the note. When a merge is undone while the server, which already moved the links, cannot be reached, only a message says that the links stayed on the kept tile.

## Progress

- [x] Note, sending, undo, message, tests ([#423](https://github.com/Djabx/lifelog/pull/423))
