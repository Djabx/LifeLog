# 0061. An entry of the journal opens on a reading page

- Status: implemented
- Date: 2026-12-23
- Related: ADR 0060 (trace viewer), ADR 0002 (the page never holds the entries), PR #397

## Context

The journal tab felt like an edit mode: a tap on an entry opened its form. For a run, Alex wants to read the entry (route, figures, note) and move from one entry to the next. A coffee has nothing to read.

## Decision

- A tap opens a **reading page** (`#/t/<tile>/e/<event>`): route, date, figures, note, elevation, comparison with the month and the neighbouring entries, files. A pencil opens the form.
- Swipe, two buttons, the bars and the arrow keys move to the neighbouring entry. Moving replaces the address, so one step back returns to the journal, where it was left.
- The journal of such a tile is grouped by month, and an entry with a route shows its shape.
- It applies to tiles with measures, a length, or a route among the entries shown. The other tiles keep their list and the form. Planned, running and incomplete entries still open the form.

## Options considered

Alex chose the first of three mockups.

- Journal then reading page: keeps the overview and gives each entry a whole page.
- Journal as large cards: nothing to open, but one or two entries on screen at a time.
- One entry with a strip of bars: quick to browse, but no list. Its bars are kept in the reading page.

## How

`app/`: `Store.journalAround` (keyset query, at most 6 entries on each side) and `readEvent` in the worker's api, `EventPage.svelte`, `TraceHero.svelte`, `RouteThumb.svelte`, `lib/routes.ts` (last 3 routes, miniatures read one file at a time once on screen), `lib/reading.ts`. `TileDetail` stays mounted behind the page. No server or model change.

## Consequences

- The « Route » button of ADR 0060 in the journal is replaced by the miniature: the route is on the reading page, one more tap for full screen.
- Miniatures never load map tiles. In server mode, a file this device does not hold is fetched to draw its miniature, again after each restart of the app; storing the miniature with the attachment is a possible follow-up.

## Progress

- [x] reading page, journal by month, miniatures
