# 0064. Linked calendars and Strava imports find the events of a merged tile

- Status: implemented
- Date: 2026-12-24
- Related: [ADR 0063](0063-events-of-a-merged-tile-are-recognised.md)

## Context

ADR 0063 left two connectors that match events by id alone, and the id is made from the tile. After a merge:

- A linked calendar added every event it still has a second time, moved the upcoming ones that came with the merge to the trash, and a reimport erased all of those for good.
- Importing a Strava export again added its activities a second time.

The `uid` alone does not name a calendar event: all the occurrences of a recurring event share it, and `event.source` does not hold the occurrence.

## Decision

- **Strava**: recognise an activity by its source, as in ADR 0063, and leave it as it is: the merge gave its measures other fields, so the import cannot tell whether the export changed, and rewriting it would lose the person's edits.
- **Calendars**: an event of the tile whose id does not come from this tile is looked for under the ids that the user's other tiles would have given it, including tiles in the trash and tiles erased for good (their ids stay in `purge`). When two calendars hold the same event, each one first takes the event it brought.

## Options considered

- Match calendar events by `uid` and start time: an occurrence that is moved in the calendar after the merge would be missed.
- Add the occurrence to `event.source`: events already there do not have it, which is where it is needed.

## How

`connectors/calendar/server/mod.rs` (`plan`, `all_tile_ids`): the search only runs when the tile holds calendar events that this reading does not name. `connectors/strava/server/mod.rs`: `known_events` for each target tile. Tests: a merge followed by a reading and a reimport (calendar, with the merged tile erased for good), and by a second import (Strava).

## Consequences

Copies made before this fix stay. As in ADR 0063, an event erased for good after a merge can come back; so can one put in the trash before it, since a merge only moves the live events. Files imported by the app itself (`.ics`, GPX, TCX, FIT) still match by id alone (fixed by [ADR 0066](0066-app-imports-follow-the-common-rules.md)).

## Progress

- [x] Calendars
- [x] Strava export
- [x] Tests and docs ([#401](https://github.com/Djabx/lifelog/pull/401))
