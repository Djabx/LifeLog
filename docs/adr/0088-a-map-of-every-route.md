# 0088. A map of every route, coloured by how often each place was passed

- Status: implemented
- Date: 2026-12-26
- Related: ADR 0060 (trace viewer and its OpenStreetMap background)

## Context

Alex wants a geographic heat map of where they ran and rode. The traces are files attached to events. Constraints: standalone and offline use, memory that does not grow with the amount of data, and positions that are private and must go when an event is deleted for good.

## Decision

- A « My routes » screen, opened from the home header when at least one trace exists. One heat map of all of them; the colour and width of a stretch say how many outings went there. Chips keep or leave out a tile; a period narrows to this year or the last twelve months. A tap lists the outings that passed there.
- Each trace is read once on the device and kept as the steps it makes on a grid (Web Mercator, level 20, about 27 m at 45°). A position near a cell already travelled stays in it, so that GPS noise does not draw one street twice. The map is an SQL aggregate over those steps, for the area on screen and coarser when zoomed out. It opens on the area with the most outings, and the colour scale runs up to the busiest stretch on screen.
- The index is local and derived: never synced nor exported, rebuilt from the files, erased with them.
- From far away, where routes are too small to see, each place shows as a dot with its number of outings; a tap goes there.
- Two sources of one outing (linked events) count once.
- The OpenStreetMap background is the same switch as in the trace viewer, off by default.

## Options considered

- Colour by activity, or explored squares: shown as mockups; Alex chose the heat map.
- Parse every file each time the map opens: simple, but slow and unbounded in memory.
- Keep simplified lines in memory and draw them translucent on a canvas: memory grows with data, and a tap cannot name the outings.
- Build the index on the server: the standalone mode would have no map.

## How

`app/`: `lib/io/route-cells.ts` (points to grid steps), `lib/db/route-map.ts` (two local tables, queries), `ui/screens/Routes.svelte`, and the pan, zoom and background of `TrackMap.svelte` moved to `MapFrame.svelte` so both maps share it. No server change (`img-src` already allows the tiles). One PR, with tests.

## Consequences

The first opening reads every trace (in server mode it downloads those the device does not hold). Parallel streets closer than one grid cell merge. The first file read sets the line a street is drawn on.

## Progress

- [x] index, queries, screen, tests
- [x] 2026-12-30: the tile chips and the period list became two lists, one tile or all, and any year then one of its months.
- [x] 2027-01-01: a smaller index (a step names its file by a number and is its own key: about 75 bytes instead of 294), with a version (`ROUTE_VERSION`): when the code that reads a file changes, the files are read again. During the first reading the map is refreshed after 25, 50, 100… files.
