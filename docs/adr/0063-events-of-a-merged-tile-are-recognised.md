# 0063. Events that came with a merged tile are recognised by their source

- Status: implemented
- Date: 2026-12-24
- Related: [ADR 0056](0056-garmin-personal-api-connector.md)

## Context

The id of an event read by a connector is made from the tile and the source's own id (`uid`), so reading again finds it. When a tile is merged into another one, its events move and keep the id they had, and its links follow. The next reading then makes other ids, for the kept tile, and adds again whatever it reads a second time. Garmin reads the last 14 days each time: the runs of the two weeks before a merge came back twice. Steam does the same for a game played again. The trace a moved Garmin event was still waiting for was also dropped, since it was looked for under the new id.

## Decision

The connectors that add events with `connector::append` (Garmin, Steam, Lichess) recognise an event of the tile by its id, or by its source: the same connector and the same `uid`, events in the trash included.

## Options considered

- Give moved events a new id when merging: an id is what sync, attachments, links and erasures refer to; undoing the merge would have to change them all back.
- Keep in the link the tile its ids come from: it does not help the links already moved, nor a stream ticked again on the kept tile.
- Merge the two events as the same fact (`dedupe.rs`): it hides the copy instead of not making it, and only covers outings.

## How

`server/src/connector.rs`: `known_events` reads the ids and sources of a tile, `append` skips what is known either way (Garmin, Steam, Lichess). Garmin also finds the event to attach a trace to through it. Forges already compare by commit, and the Apple Health import by its samples' ids. Tests: a merge followed by a reading, for Garmin and Steam.

## Consequences

Copies made before this fix stay: delete one of the two, it does not come back. An event erased for good after a merge leaves only its old id behind, so it can still come back if the source is read again over that period.

Not covered, and still matched by id alone: linked calendars (their events also need the occurrence of a recurring event, which `event.source` does not hold) and importing a Strava export again after a merge.

## Progress

- [x] Recognise events by their source
- [x] Traces of moved Garmin events
- [x] Tests and docs ([#400](https://github.com/Djabx/lifelog/pull/400))
