# 0093. One rule for the measures that add up

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `UX-18` (`audit/ux.md`), replaces one rule of [ADR 0085](0085-month-and-year-overview.md), follows [ADR 0089](0089-the-statistics-follow-the-picked-period-and-measure.md)

## Context

The statistics tab totals a measure without a unit ("glasses"), the overview averaged it. The same month of the same tile read "42" on one screen and "2.1 on average" on the other, and the overview had no highlight for it.

## Decision

The overview follows the rule of the statistics: a measure without a unit is totalled, unless its tile shows an average (a success rate). Units keep their rule: distances, durations and the like are totalled, weights and rates averaged.

## Options considered

- Average it on both screens: ADR 0089 dropped it, as most measures without a unit are counts.

## How

`app/`: `totals` in `domain/overview.ts` is the only rule left; tests in `overview.test.ts`.

## Consequences

A score noted without a unit (a mood out of 10) is now totalled in the overview, as it already was in the statistics. Giving it a unit, or having the tile show its average, makes both average it.

## Progress

- [x] code and tests (https://github.com/Djabx/lifelog/pull/450)
- [x] audit row set to `fixed`
