# 0072. The tabs of a tile's page are components

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-20`, [ADR 0002](0002-memory-bounded-sync-and-tile-screens.md), [ADR 0008](0008-store-and-screens-in-parts.md)

## Context

`TileDetail.svelte` reached 1,007 lines, the largest screen of the app. It held the journal, the statistics with their chart, the origin filter, the dialogs and the navigation to the reading page. ADR 0008 left its split for later, and two features were added since.

## Decision

The journal and the statistics become `TileJournal.svelte` and `TileStats.svelte`. The screen keeps what the tabs share: reading the data, the origin filter, the navigation, the dialogs, and the state that must survive a change of tab (the number of entries shown, what the chart shows).

## Options considered

- Split by feature inside the statistics too (chart, figures): the parts share the picked measure and period, so it would add props without making a part simpler.
- Let each tab own its state: the chart and the journal would go back to their start each time the tab changes.

## How

The tabs receive the views the worker made and report with `onopen` and `onedit`; the kept state is bound. The line of measures, used by both, is `measureText` in `app/src/lib/reading.ts`. No change for the user.

## Consequences

A new journal feature touches `TileJournal.svelte` only, unless it reads more data. `Dashboard.svelte` and `TileForm.svelte` are now the largest screens.

## Progress

- [x] Split, test of the kept state ([#418](https://github.com/Djabx/lifelog/pull/418))
