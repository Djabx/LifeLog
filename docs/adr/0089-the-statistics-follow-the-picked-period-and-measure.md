# 0089. The statistics follow the picked period and measure

- Status: implemented
- Date: 2026-12-26
- Related: [ADR 0072](0072-the-tabs-of-a-tile-are-components.md), [ADR 0085](0085-month-and-year-overview.md)

## Context

The figures at the top of a tile's statistics (total, this week, this month, this year) count events. On an "alcohol" tile with a "number of glasses" measure, the glasses are what matters. The chips that pick a period and a measure sit under these figures and only set the chart and the calendar. Alex asked for the chips to move above and to set the global figures.

## Decision

- The chips open the statistics tab and set everything below them.
- The figures are: total, the running period, the previous one, the average period and the highest one, for the picked period and measure. They replace the three fixed ones (week, month, year), each now one tap away.
- A measure that does not add up (a weight, a score with a unit) shows the average of the running and previous periods, the overall average and the min / max, with a line that says so.
- Record and streaks are about days with or without an event: they stay the same whatever the measure.
- The tab opens on the measure (and period) the tile shows on the home screen, else on the number of events; a goal's period comes first.

## Options considered

- Keep the week, month and year figures and only change their measure: the period chips above would then change nothing in them.
- Keep them and add the average and highest period: nine figures or more, which push the chart off a phone's screen.
- Use the overview's rule as is for what adds up: it averages a measure without a unit, and "number of glasses" often has none. The statistics table already totals every measure, so here a measure without a unit is totalled, unless the tile shows an average (a Lichess tile shows its success rate, and its rating does not add up). A unit typed by hand is averaged; setting the tile to show the measure's total makes it totalled.

## How

`app/` only: `periodFigures` in `domain/days.ts` (from the day totals, so no entry reaches the page), `totals` in `domain/overview.ts`, `TileStats.svelte`, and the opening choice in `TileDetail.svelte`. Tests in `days.test.ts`, `overview.test.ts` and `detail.test.ts`.

The average covers the finished periods since the first entry (the first value for a measure), empty ones included; the running period is left out, as it would pull it down.

## Consequences

The week, month and year are no longer visible at once. Period tiles (sleep) keep their figures and gain the time spent per period; their total stays a number of periods. The colours of the calendar still follow the day's sum, whatever the measure. The curve of a measure still shows the average per event, not the total of each period.

## Progress

- [x] code and tests
- [x] `docs/SPEC.md`
