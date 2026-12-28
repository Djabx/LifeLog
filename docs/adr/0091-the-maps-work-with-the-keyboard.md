# 0091. The maps work with the keyboard

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `UX-15` (`audit/ux.md`), [ADR 0088](0088-a-map-of-every-route.md)

## Context

On the map of every route, the outings of a place, and the way to a far-away place, open only from a tap on the drawing. It could not take the focus, and only the zoom buttons worked without a pointer: keyboard, switch and screen reader users read the totals but could reach no outing.

## Decision

A map that moves takes the focus. The arrow keys move it, + and − zoom, and Enter does what a tap at its centre does; a ring marks the centre while the map has the keyboard focus. The keys are said to screen readers with the map's name. What Enter finds shows in the panel at the bottom, which is announced and whose outings are buttons.

## Options considered

- A list of the places as buttons beside the map: works far out only, and says nothing of the stretches of one town.
- Make each dot a button: the same limit, and close up there are no dots.

## How

`app/`: `MapFrame.svelte`, so the full-screen viewer of one route gets the same keys (Enter shows the figures of the point at the centre). The moving map has the role `application`, so that screen readers pass it the arrow keys; the still preview stays an image. Tests in `routes.test.ts`.

## Consequences

Arrow keys with Alt, Ctrl or Cmd keep their meaning in the browser. Each step is 30 pixels whatever the zoom, so that no dot or stretch falls between two steps. In the viewer of one route, Enter does nothing when the route is not near the centre.

## Progress

- [x] code and tests (https://github.com/Djabx/lifelog/pull/450)
- [x] audit row set to `fixed`
