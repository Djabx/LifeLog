# 0066. The imports of the app follow the common rules

- Status: implemented
- Date: 2026-12-24
- Related: [ADR 0064](0064-calendars-and-strava-after-a-merge.md), [ADR 0065](0065-common-rules-tested-on-every-connector.md)

## Context

ADR 0065 runs one list of rules on every connector of the server. The app also reads on its own: `.ics` files, GPX/TCX/FIT files, Apple Health exports and Lichess. The same list, run there, failed in two ways:

- After a merge, a calendar file, a GPX/TCX/FIT file and Lichess added again the events that came with the merged tile. Apple Health did not.
- A calendar event erased for good came back when its file was imported again.

## Decision

- Run the rules in the app too, on every connector whose manifest says `browser: true`.
- Files (GPX, TCX, FIT) and Lichess recognise an event by its source, as Apple Health did, and leave one that came with a merged tile as it is (ADR 0064 says why).
- Calendar files look for an event under the ids that the other tiles would have given it, like linked calendars: all the occurrences of a recurring event share one `uid`.
- Calendar files leave out what was erased for good, like every other import.

## Options considered

- Change the ids of the events when tiles are merged: it would break the undo of a merge, and every device and server that knows the old ids.

## How

`app/src/test/contract.ts` holds the rules; `connectors/<id>/app/contract.test.ts` calls them, and a test in `connectors.test.ts` fails when that file is missing. `app/src/lib/db/moved.ts` holds the search by source, taken out of the Apple Health import. The calendar import became asynchronous, because ids are computed with the browser's SHA-256; nothing is computed unless the tile holds events of the file under another id.

## Consequences

Copies made before this fix stay. As on the server, an event erased for good after a merge, or put in the trash before it, can come back.

The rules do not say where a reading goes after a merge: the Lichess account of a device still points at the merged tile, so its next reading makes a new tile.

## Progress

- [x] Rules, on the calendar, Apple Health, Lichess and trace connectors
- [x] Fixes and docs ([#404](https://github.com/Djabx/lifelog/pull/404))
- The Lichess account of a device follows a merged tile: [ADR 0067](0067-lichess-account-follows-a-merged-tile.md)
