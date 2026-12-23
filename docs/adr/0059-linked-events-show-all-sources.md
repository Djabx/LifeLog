# 0059. An event linked by hand shows all its sources, and keeps its unknown measures empty

- Status: implemented
- Date: 2026-12-23
- Related: [ADR 0002](0002-memory-bounded-sync-and-tile-screens.md) (folding on read), [ADR 0056](0056-garmin-personal-api-connector.md)

## Context

Two bugs met on the same event, a run read from Garmin and linked by hand to its Strava twin:

- The journal showed only the Garmin icon. The icons come from the `also` list that the server writes in `event.source` when it merges duplicates by itself; a link made by hand only sets `event.same_as`.
- The tile also has an energy measure, that only Apple Health fills. The event dialog required every measure of a past event, so an event whose sources do not know one could not be saved at all, not even to edit its note.

## Decision

- An event is shown with its own source, plus those of the events folded into it. This is worked out on read, next to the measures.
- In the dialog, a measure that a past event was saved without is optional. A measure it has cannot be emptied, and a new event, a planned event to complete and a running period being ended still ask for every measure.

## Options considered

- Write `also` in the source when linking: it would change data owned by the connector, need undoing on unlink, and leave the links already made without icons.
- Make every measure optional: a hand-typed event would lose the check that catches a forgotten number.
- Make measures optional for events of a source only: a measure added to a tile later would still block its old hand-typed events.

## How

`app/src/lib/db/same-fact.ts` (`folding` reads the sources, `fold` sets `folded_sources`, never stored), `app/src/lib/origin.ts` (`originsOf`), `app/src/ui/components/EventDialog.svelte`. Tests on the store, the origins and the dialog.

## Consequences

Links already made get their icons, and lose them when unlinked. The statistics still count and filter the event under its primary source, as for the server's merges.

## Progress

- [x] Sources of linked events
- [x] Optional unknown measures
- [x] Tests and spec ([#392](https://github.com/Djabx/lifelog/pull/392))
