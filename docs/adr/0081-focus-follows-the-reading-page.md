# 0081. Focus follows the reading page

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `UX-11` (`audit/ux.md`), [ADR 0061](0061-reading-page-for-an-entry.md)

## Context

Opening an entry hides the journal, and the focus is lost with the row that had it. Coming back does not restore it. With a keyboard or a screen reader, each entry read means starting again from the top of the page, and moving to the neighbouring entry says nothing.

## Decision

- Opening an entry puts the focus on its title, the date.
- Moving to a neighbour leaves the focus where it is, so that the same button can be pressed again, and the title is a polite live region that says the new date. When the button pressed is now disabled (first or latest entry), the focus goes to the title.
- Going back puts the focus on the entry that was opened, without scrolling: the journal is already where it was left.

## Options considered

- Focus the title on each move: announces the date too, but someone who presses "previous" several times would have to come back to the button each time.
- Go back to the last entry read instead of the one opened: it may be beyond the entries the journal shows, and the page scrolls back to the one opened.

## How

`app/`: `EventPage.svelte`, `TileDetail.svelte`, `TileJournal.svelte` (each row carries its entry's id, since Safari does not focus a button on tap). Tests in `event-page.test.ts`.

## Consequences

Nothing changes to the eye: the title draws no focus ring, as it is not a control.

## Progress

- [x] code and tests
- [x] audit row set to `fixed`
