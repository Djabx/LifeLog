# 0025. A star rating is a measure in the unit ★

- Status: implemented
- Date: 2026-12-16
- Related: request to rate calendar shows afterwards; PR linked below

## Context

Alex feeds a tile with a calendar of shows and wants to rate the shows afterwards, with a whole number from 0 to 5 shown as stars. A plain measure could hold the number, but it is a free numeric field, required once the event is past, with no stars.

## Decision

A measure whose unit is `★` is a rating. It is stored as an ordinary number in `event.measures`, so there is no table, column, sync, export or import change, and a calendar re-read (which only adds new events) never erases it.

- Entry dialog: five tappable stars (plus a 0), tapping the current star clears it; always optional.
- A rating is never required: `+1` saves at once on a tile with only a rating, and a past planned event is not « to complete » for lack of one.
- Journal and day list show `★★★☆☆`; statistics keep the average and the tile can show the average.
- Tile form: « Add a star rating » (one per tile).

## Options considered

- A column `event.rating`: rejected, a new synced column and a migration for what a measure already carries.
- A rating kind on the tile: rejected, a unit marker is enough and works for any tile.

## How

`lib/domain/rating.ts`, `StarInput.svelte`, `EventDialog`, `TileDetail`, `TileForm`, `quicklog`, `planned`; strings in `en.ts`/`fr.ts`; `docs/SPEC.md`, `docs/MODEL.md`, `README.md`.

## Consequences

The unit `★` is reserved. Ratings in other places that list entries (home rows) are not drawn as stars yet.

## Progress

- [x] domain, dialog, journal, form, tests, docs
