# 0080. The route viewer works with one finger, edge to edge

- Status: implemented
- Date: 2026-12-26
- Related: audit findings `UX-9` and `UX-10` (`audit/ux.md`), [ADR 0060](0060-trace-viewer-full-screen.md)

## Context

The full-screen viewer closes with a 36 px button, its only visible exit in the installed app. It leaves room for the notch but not for the home indicator, which covers the bottom of the panel. On touch screens the zoom buttons are hidden, so zooming out step by step needs two fingers.

## Decision

- The close button is 44 px, like the other icon buttons.
- The viewer leaves `safe-area-inset-bottom` free under its content.
- The + and − buttons of the map show on every device.

## Options considered

- Only show − on touch screens, as a double tap zooms in: a screen reader cannot double tap a point of the map, and a lone − looks odd.
- A one-finger zoom gesture (double tap and slide): hard to discover.

## How

`app/`: `TraceViewer.svelte` (class `icon-btn`, bottom padding), `TrackMap.svelte` (the `pointer: coarse` rule goes). Layout is not measured in jsdom; a test checks the zoom buttons, and the captures of the PR show the rest.

## Consequences

Two more 44 px buttons cover the right edge of the map on phones, about 100 px high together.

## Progress

- [x] code and tests
- [x] audit row set to `fixed`
