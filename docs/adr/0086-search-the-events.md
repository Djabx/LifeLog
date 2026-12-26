# 0086. The home search also finds events

- Status: implemented
- Date: 2026-12-26
- Related: asked by Alex ("if it is not too heavy")

## Context

The home search finds tiles. Finding one concert or one outing means knowing its tile and scrolling its journal. The only text an entry has is its note (the title of a calendar event, of an activity, a commit message). A database can hold well over 50,000 entries, the app works offline, and its memory must not grow with the data.

## Decision

The home search also lists the events, of every tile, whose note matches: newest first: 20, then 50 more at each tap. Each word must be in the note or in the name of the event's tile, and at least one of them in the note (a tile name alone already finds the tile).

The database does the matching with `GLOB` and one character class per letter (`[eEéÉèÈêÊ]`), so case and French accents are ignored without a new column, index or table.

Measured with SQLite WASM on 100,000 entries (50,000 with a note), on the CI-class machine of the session: 70 to 250 ms a query.

## Options considered

- A JavaScript folding function called for each row: exact for every accent, but 300 to 450 ms on the same data, several times that on a phone.
- A folded copy of the note, or an FTS5 index: faster, but a new column or table to migrate, keep in step through sync and imports, and export. Not worth it at this size.
- Reading the notes into the page: memory would grow with the data.

## How

- `app/src/lib/db/search.ts`: the pattern and the query, run in the database worker.
- Home screen: an "Events" list under the tiles found, asked 200 ms after the last keystroke, from two letters. A past entry opens on its reading page, and back returns to the results; a planned or running one opens the entry form.
- Tests: the query (`search.test.ts`) and the screen (`search-events.test.ts`). No change of schema, sync or server.

## Consequences

- A note stored with separate accent marks (decomposed Unicode) or with letters outside the classes (`œ`, `ø`) is only found when typed as written.
- Measures, attached files and source names are not searched.
- If queries get slow on much larger data, an FTS5 index can replace the query without changing the screen.

## Progress

- [x] Search and screen
