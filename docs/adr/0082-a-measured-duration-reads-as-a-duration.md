# 0082. A measured duration reads as a duration everywhere

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `UX-12` (`audit/ux.md`)

## Context

A measure in minutes or hours reads "1 h 03" in the journal and on the reading page, but "63 min" on a tile, and "3,412" in the statistics. The rule of the app is durations on a human scale.

## Decision

Tiles, the statistics table and the curves write such a measure as the journal does. In the table and the legend, its name no longer carries its unit, since each value has it.

## Options considered

- Change only the table: the tile is what is seen most.
- Keep raw numbers on the axis of the curves: the same measure would read two ways on one screen. When measures of several units share the axis, it does keep plain numbers, as no unit fits all.

## How

`app/`: `bareValue` and `fieldTitle` in `lib/reading.ts`, used by `lib/figure.ts` and `TileStats.svelte`; `LineChart.svelte` takes a format per curve. Tests in `reading.test.ts`, `figure.test.ts` and `detail.test.ts`.

## Consequences

From 48 hours, a total reads in days ("2 d 9 h"), as elsewhere. Measures in seconds stay as they are: they are mostly short times (a plank, a lap), which a duration rounded to the minute would lose.

## Progress

- [x] code and tests
- [x] audit row set to `fixed`
