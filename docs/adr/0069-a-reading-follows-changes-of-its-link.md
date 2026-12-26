# 0069. A reading follows the changes of its link

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-17`, [ADR 0042](0042-link-state-keeps-the-epoch.md), [ADR 0063](0063-events-of-a-merged-tile-are-recognised.md), [ADR 0065](0065-common-rules-tested-on-every-connector.md)

## Context

A reading works on the links as they were when it began, and a first reading can last minutes. When a tile was merged meanwhile, events and files went on to the merged tile and the cursor moved past them. When a setting was changed, the change cleared the cursor and the reading then wrote its own back. In both cases data was missing for good, without an error. Garmin had a guard for the settings only; the other connectors had none.

## Decision

The core owns the guard, for every connector:

- `save_connector_link_state` takes the link that was read and writes only when its tile, settings and epoch are still the same. The unguarded writer is gone.
- A reader asks `link_unchanged` before it writes events and stops when the link changed.
- A request made during a reading leaves a mark, and the account is read again as soon as that reading ends, instead of a wait of 10 seconds at most.
- A merge reads the account again if it was being read. When events of the connector are still in the merged tile (written since the device last synced), the link also starts over: the next reading brings them to the kept tile, where those that moved are recognised.

## Options considered

- Refuse a merge or a change of settings during a reading, as a reimport does: simple, but it blocks the person for minutes.
- A `version` column on `connector_link`, raised by every change: a migration for what the tile, the settings and the epoch already say.
- Move the events left behind on the server: only the app knows which field takes which measure.

## How

`Engine::ask` and `Guard::done` in `server/src/connector.rs`, the two functions in `accounts.rs`, the restart in `merge_links.rs`, and the five readers. Two rules in `server/tests/common/contract.rs`, run for every connector with accounts: the tile is merged at each request of a first reading in turn, and the settings change during one.

## Consequences

A reading that is overtaken does its work twice, which is cheap next to losing data. After a restart, Garmin asks again for the file of every event without one, so a file removed by hand may come back. Steam's time played cannot be read twice (`Reader::rereads` is `false`): its cursor is kept, and minutes written between the last sync of the device and the merge stay in the merged tile. Lichess now stays quiet (no webhook) on any reading from the start, also for a tile linked to an account that was already read; a first reading that finds nothing is remembered (`read` in the state), so the first game played afterwards does call them. The app moves the links of merged tiles ([ADR 0076](0076-links-of-a-merge-made-offline.md)) only once the merge is synced: the server would otherwise take the events it does not know as moved for forgotten ones, and read them twice. A link that starts over reads the whole history, so events deleted in the merged tile can come back: the app takes along what was left behind, so that this is rare ([ADR 0077](0077-events-that-reach-a-merged-tile-late.md)).

## Progress

- [x] Guard, readers, rules, docs ([#415](https://github.com/Djabx/lifelog/pull/415))
