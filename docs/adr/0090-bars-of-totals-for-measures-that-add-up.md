# 0090. Bars of totals for the measures that add up

- Status: implemented
- Date: 2026-12-26
- Related: follows [ADR 0089](0089-the-statistics-follow-the-picked-period-and-measure.md) (#442)

## Context

Since ADR 0089, the figures of a tile total the picked measure over a period, but the chart below still draws a curve of its average per event: "10 glasses this week" above a point at 2.5. Alex asked for bars instead, for the glasses and for as many statistics as it suits.

## Decision

- A measure that adds up (same rule as the figures, `totals`) is drawn as bars, one per period, with its total. The line under the range gives the total of the measure.
- A measure that does not (weight, heart rate, success rate), or that goes below zero, keeps its curve of averages, and no total in the table.
- These curves are made to be read with few values, as weights and heart rates are often sparse: each value is written by its point where there is room, a dashed line spans the periods without any, and a lone curve shows the spread (lowest to highest) of a period with several values.
- "All measures" shows one bar chart per measure that adds up, then the others together as curves.

## Options considered

- Bars for every measure: a total of weights means nothing, and bars of averages start at zero, which flattens the small changes one looks for.
- Several measures side by side in one bar chart: kilometres and minutes share no scale.

## How

`app/` only: `TileStats.svelte`; `BarChart.svelte` takes a short format for what is written above the bars (no unit, large numbers shortened, durations all in hours or all in minutes, as said under the chart), the full value being in the title. `LineChart.svelte` draws the values, gaps and spread. Tests in `detail.test.ts`.

## Consequences

The average per event of such a measure is read in the table under the chart, over the whole range, no longer period by period. The goal's line stays on the chart of events (or hours) only, since a goal counts those.

## Progress

- [x] code and tests
- [x] `docs/SPEC.md`
