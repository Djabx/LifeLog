# 0028. Source filter in the journal, accounts named in a tile's external data

- Status: implemented
- Date: 2026-12-16
- Related: Alex, after ADR 0047: the journal cannot be filtered by source, and a tile fed by two commit accounts only says « Commits »

## Context

The statistics tab has one chip per source to switch it on or off; the journal, where one reads the entries, has none. In a tile's External data, the accounts feeding it showed no instance.

## Decision

- The chips are drawn above the journal as well as the statistics, from one choice (`hiddenOrigins`). The journal reads its page with the switched-off origin groups left out in SQL (`Store.pastEvents(…, hide)`), before the page limit, so a page stays full.
- Each link of a connector in a tile's External data shows the account's instance (`account_detail` of the manifest, ADR 0047) next to its name.

## Options considered

- A separate filter for the journal: rejected, two states for one idea.

## How

`TileDetail.svelte` (snippet `sourceFilter`), `store.ts`, `api.ts`, `state.svelte.ts`, `ConnectorLinks.svelte`; SPEC and CONNECTORS.

## Progress

- [x] filter, instance in links, tests, docs
