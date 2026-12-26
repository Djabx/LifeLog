# 0085. Month and year overview across tiles

- Status: implemented
- Date: 2026-12-26
- Related: mockups A/B/C, option "A + highlights" chosen by Alex

## Context

Statistics only exist per tile. Alex wants to look back on a month or a year across all tiles. They
do not want the app to ask for attention: no notification, badge or banner. The page must work
without a server, and page memory must not grow with the data (ADR 0002).

## Decision

A new screen, `#/overview/<month|year>/<key>`, opened from a button of the home screen. One card per
tile (count, or average length for periods; totals of the measures; small bars; difference with the
previous period), followed by a few highlights (longest outing, longest night, longest break from a
bad habit, biggest month). Figures are computed in the database worker, one tile at a time
(`Store.overview`, pure rules in `domain/overview.ts`).

Rules:
- A period in progress is compared with the same elapsed part of the previous one.
- No difference is shown when the tile had no entry yet in the previous period.
- A measure is totalled when its unit adds up (distance, duration, volume, energy, money, counts) or
  when the tile totals it on the home screen; otherwise it is averaged.
- Only entries that happened count (no planned ones); archived and trashed tiles are left out.
- The difference is written neutrally (no good/bad colour, no judgement).

## Options considered

- Cards with bars (A) plus highlights (B): chosen.
- Highlights first (B): says less about each tile.
- Mosaic of days and months (C): compact, but the amounts are hard to read.
- A recap announced at the end of a period: dropped, the page is opened by choice only.

## How

`app/` only, no schema or server change. Domain tests for the rules, screen tests for the page.

## Consequences

The summary reads every tile's entries when the page opens, as the home screen does. Place names
or notes are not summarised.

## Progress

- [x] screen, computation and tests (https://github.com/Djabx/lifelog/pull/436)
