# 0060. A full-screen trace viewer, coloured by speed, with an optional map

- Status: implemented
- Date: 2026-12-23
- Related: the trace viewer (GPX, TCX, FIT), PR #395

## Context

The viewer was a small outline inside the entry dialog: no zoom, no link between the profile and the route, no speed. Alex finds it unpleasant and asks for a speed gradient like Garmin's. Traces are personal (they show where the person lives), and the app must work standalone and offline.

## Decision

- Placement: the route is previewed at the top of its entry, and the journal has a « Route » button that opens the viewer in one tap (Alex: what matters is where the map is and how one interacts with it, more than its looks).
- A tap on the route shows that point on the map itself; a double tap zooms; the figures fold away to leave the whole screen to the map.
- The trace opens full screen: the route on top, the figures and profiles below.
- The route is coloured by speed, from blue (slow) to red (fast), between the 5th and 95th percentiles so one GPS spike does not flatten the scale. Speed is taken over about 20 s. A file without times keeps one colour.
- Drag, pinch, wheel and buttons zoom the route. Sliding on a profile, or the slider under it, marks the matching point with its distance, elapsed time, speed and elevation.
- An OpenStreetMap background is offered, **off by default**, confirmed once with what it sends, and remembered per device.

## Options considered

- Map always on: simpler, but opening a trace would tell OpenStreetMap where the person was.
- No map at all: nothing leaves the device, but a route on a plain background is hard to read.
- A mapping library (Leaflet, MapLibre): heavier than the few lines needed to place raster tiles under an SVG.

## How

`app/`: `lib/io/track.ts` (Web Mercator, speeds, colour scale), `TrackView.svelte`, `TrackMap.svelte`, `TraceViewer.svelte` (the full-screen dialog), `TracePreview.svelte` (top of the entry), the journal button in `TileDetail.svelte`, `attachmentTraces` in the local store. `server/`: `img-src` allows `https://tile.openstreetmap.org`. One PR, with tests.

## Consequences

With the map on, tile requests carry the area viewed, the IP address and the app's origin (OpenStreetMap requires a referrer). Tiles are not cached for offline use, as OpenStreetMap's policy forbids bulk downloading.

## Progress

- [x] viewer, speed colours, optional map, preview in the entry, « Route » button in the journal
