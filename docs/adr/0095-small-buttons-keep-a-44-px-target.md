# 0095. Small buttons keep a 44 px target

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `PROC-9` (`audit/process.md`), PR #453, ADR 0053

## Context

Controls under the 44 px touch target account for 7 of the 19 UX findings (UX-1, 3, 5, 6, 9, 13, 17), each fixed on its own screen. The shared class kept making new ones: `.btn.small` was 36 px high and more than 80 buttons use it. Nothing written said 44 px, so a new screen could ship under it and wait for the next audit.

## Decision

- `.btn.small` means smaller text and padding, never a smaller target: it keeps the 44 px height of `.btn` and is at least 44 px wide.
- Every chip that is a button (`button.chip`, drawn by each screen) gets the same minimum in `app.css`, and so does the "Tiles / List" switch of the home screen: their height came from their padding, 35 to 39 px. The same goes for the "to confirm" button of a tile, the source buttons of the tile form, the month title of the date picker, "skip" in the entry dialog and the source chips of the Apple Health import.
- The other controls whose CSS wrote less follow: the log buttons of the tiles, the selection bar, the colour swatches, the position slider of a route, the checkbox of a row in "Organise".
- A test, `app/src/ui/touch-target.test.ts`, reads the CSS of the app and of the connectors and fails on a control given less than 44 px. An exception is listed there with its reason.
- The `reviewer` agent checks the rule on what the test cannot see.

## Options considered

- Keep the 36 px look and extend the tap area with a pseudo-element: neighbouring areas would overlap where buttons are 6 to 8 px apart (already dropped in ADR 0053).
- Go on control by control: what we did; it costs a finding and a commit each time.
- Measure the rendered sizes in a browser in CI: sees everything, but the project has no browser tests and this rule alone does not justify them.

## How

`app/src/app.css`, `TileCard.svelte`, `SelectionBar.svelte`, `TrackView.svelte`, `TileForm.svelte`, `Dashboard.svelte`, `DateTimeInput.svelte`, `EventDialog.svelte`, `Attachments.svelte` (label centred in the taller button), `HealthImport.svelte`, the test, `vite.config.ts` (lets a test read `app.css`) and `.claude/agents/reviewer.md`.

## Consequences

Rows of small buttons are 8 px higher, rows of chips 5 to 9 px. Text links inside a line ("All", "None") stay as they are. The test only knows the heights written in the CSS: a control whose height comes from its padding alone is left to the reviewer and to the UX audit.

## Progress

- [x] CSS, test and reviewer rule
