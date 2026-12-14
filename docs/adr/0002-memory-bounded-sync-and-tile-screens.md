# 0002. Push in pages, fold only what is in hand, tile screens from day totals

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-2` (`audit/architecture.md`), hard constraint "app memory must not grow with data" (since 2026-12-06)

## Context

The home screen already reads one summary per tile, computed in the worker (PRs #120, #121). Three paths still hold every row at once:

1. **Push**: `changesSince(pushedHlc)` builds one `ChangeSet` with every change, copies it to the page, which only then cuts it into chunks. On a first sign-in or after a switch of account (`pushedHlc = ''`) that is the whole database, for example a large Apple Health import.
2. **Tile screens**: `tileEvents` loads every entry of the tile into the page and reloads them after each change; `TileDetail` (stats, charts, calendar, history) and `TileForm` (preview, what the imports brought) compute from that list. A tile fed by Health samples holds hundreds of thousands of entries.
3. **Same-fact folding**: `folding()` reads every linked entry of the database on each call, and `summaries()` calls it once per tile: time O(tiles × links), and a set the size of all links.

## Decision

1. **Push in pages**: the worker gives the local changes after a timestamp in pages of about 2000 rows (`changesPage`), oldest first, never splitting one timestamp. The client posts each page and saves `pushedHlc` after it, so a push cut short resumes where it stopped.
2. **Fold only the entries in hand**: `folding(ids)` reads only the links that touch the given entries (`json_each`); the full scan stays for the CSV export, which reads everything anyway.
3. **Tile screens from day totals**: the worker computes the tile's view (`buildView`, as for the home summaries) and returns it without the entries, plus one row per day (count, hours, and count/sum/min/max per measure). Charts, range summaries and the calendar are built from these day rows, which are bounded by the number of days, not of entries. The history list and a calendar day's entries are read in pages from the worker. The origin filter of the statistics is passed to the worker.

## Options considered

- **For 3, a lighter projection of the entries** (only id, dates, measures): five times smaller, but still grows with the data. Rejected: the constraint is about growth, not size.
- **For 3, a time window** (load only the last N periods): bounded, but the all-time figures (records, streaks, achievements, the calendar's year view) would be wrong or need their own queries anyway. Day totals give the same bound and keep every figure exact.
- **For 1, streaming the response** instead of pages: needs a streaming body on both sides for no gain over pages, which also make the push resumable.

## How

One PR for `ARCH-2`, one commit per part:

- Parts 1 and 2: `Store.changesPage`, client push loop, `folding(ids)`; tests for paging, resumption and folding across pages.
- Part 3: worker `tileDetail(id, now, opts)` with day totals, chart helpers that read day totals, `TileDetail` and `TileForm` without `tileEvents`; paged history; tests on the helpers and the screens.

## Consequences

- Memory of the page no longer grows with the number of entries on these paths. The worker still reads a tile's entries while it computes its view (as for the home summaries) and lets them go: the peak is one tile, briefly, never the database.
- Origins are counted and filtered by group (`originGroup`: connector, and account or calendar), which the page names from one entry of each group.
- The chart helpers get a second input form (day totals); the old event-based ones stay for the tests and the export until nothing uses them.
- `listAllEvents` stays for the CSV export only.

## Progress

- [x] Push in pages, folding of the entries in hand
- [x] Tile screens from day totals
