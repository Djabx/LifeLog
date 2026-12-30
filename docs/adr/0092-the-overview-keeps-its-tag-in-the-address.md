# 0092. The overview keeps its tag in the address

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `UX-16` (`audit/ux.md`), [ADR 0085](0085-month-and-year-overview.md)

## Context

Opening a tile from the overview and coming back found the same month, which is in the address, but no longer the chosen tag. Going through the tiles of one tag meant picking it again each time.

## Decision

The tag goes in the address too: `#/overview/month/2026-12?tag=Sport`. Changing the period keeps it; opening the overview from the home screen starts with every tile (amended, see Progress). A tag that no tile of the period has is ignored: every tile shows.

## Options considered

- Module state, as for the home search and the route map: it would also come back when the overview is opened anew, and needs a rule to forget it.

## How

`app/`: `lib/router.svelte.ts`, `App.svelte`, `Overview.svelte`. Test in `overview.test.ts`.

## Consequences

As with the period, choosing a tag replaces the address and adds no step to the back arrow. The page starts from the top after a choice or on the way back, like every screen.

## Progress

- [x] code and tests (https://github.com/Djabx/lifelog/pull/450)
- [x] audit row set to `fixed`
- [x] later: the chips are the home screen's, so `?tag=` can also hold the Favorites or No tag key, and only a chip that no longer exists shows every tile; a chip with nothing in the period stays chosen
- [x] later, asked by Alex: opening the overview from the home screen starts on the home screen's chip, no longer on every tile; choosing a chip in the overview does not change the home screen's
