# 0065. The same rules are tested on every connector

- Status: implemented
- Date: 2026-12-24
- Related: [ADR 0063](0063-events-of-a-merged-tile-are-recognised.md), [ADR 0064](0064-calendars-and-strava-after-a-merge.md)

## Context

Each connector has its own tests. The checks they share (reading twice adds nothing, what is in the trash stays there) were written again for each, or forgotten: nobody tested a reading after a merge, and five connectors out of seven made duplicates there.

## Decision

One list of rules in `server/tests/common/contract.rs`, run on every connector the server reads or imports:

- events say which connector they come from;
- reading the same things again changes nothing, not even a stamp;
- a note edited in LifeLog stays;
- an event in the trash stays there;
- an event erased for good does not come back;
- after its tile is merged into another one, events are recognised, with their edits.

Each reading again also brings one new thing, which must be the only new event: a reading that does nothing cannot pass.

## Options considered

- A checklist in `docs/CONNECTORS.md` only: it was there, and the merge was not on it.
- One generic fake service for all the connectors: each service speaks its own language, so the fakes that exist are reused instead.

## How

A connector implements `Subject` in its own test file (start the fake service, read, read again, give one more thing) and calls `contract!`, which makes one test per rule. `every_connector_follows_the_common_rules` (`server/tests/connectors.rs`) fails for a connector that does not. A new rule is one function and one line of the macro.

## Consequences

A new connector gets the rules from the start, and a new rule is tried on all of them. What only the app imports (GPX, TCX, FIT and `.ics` files) and the app's own reading of Lichess and Apple Health are not covered: they run in the browser, and would need the same list there.

## Progress

- [x] Rules, on the calendar, forge, Garmin, Apple Health, Lichess, Steam and Strava connectors
- [x] Check that no connector is left out ([#403](https://github.com/Djabx/lifelog/pull/403))
- Not done: the same rules for the imports of the app: see [ADR 0066](0066-app-imports-follow-the-common-rules.md)
