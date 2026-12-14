# 0008. The local store and the largest screens in parts

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-8` (`audit/architecture.md`)

## Context

`app/src/lib/db/store.ts` (about 1,800 lines) was the most changed file: tiles, events, same-fact folding, sync merge, trash and purge, tile merge, export writers and readers, and validation in one class. The largest screens (`Dashboard.svelte` about 1,200 lines, `TileForm.svelte`, `TileDetail.svelte`) mixed several features too. Every feature touched the same files, so stacked PRs conflicted and reviews were harder.

## Decision

- `Store` stays the one facade the worker calls (no API change). Its parts move to modules of plain functions that take the store as first argument, one subject each:
  - `db/sync-merge.ts`: changes to push, merging what was pulled, erasures;
  - `db/trash.ts`: trash, restore and purge;
  - `db/tile-merge.ts`: merging tiles and undoing it;
  - `db/same-fact.ts`: linking events of one fact and folding them;
  - `db/export-write.ts` and `db/export-read.ts`: writing and reading exports, with the row checks (`sanitize`).
  A `Store` method keeps its name and signature and calls its module. Members the modules need are no longer `private`; the worker still only reaches what `api.ts` lists.
- In `Dashboard.svelte`, the selection toolbar becomes its own component.
- Behaviour does not change: the existing tests pass unchanged, which is the check.
- Out of scope: tiles and events stay in `store.ts` (what is left is their core), the tests stay where they are, and `TileForm.svelte` and `TileDetail.svelte` are not split now (ADR 0002 already moved their data work to the worker; a split there is worth doing with the next feature that touches them).

## Options considered

- **Functions taking the store** (chosen): mechanical, no new state, one import per module, the facade keeps every caller working.
- **Mixins or several classes**: TypeScript mixins make the types harder to read for little gain; several store classes would change every caller.
- **One module per PR** (as the audit suggested): Alex asked for one PR per finding, so each module is one commit of the PR.

## How

`app/src/lib/db/{store,sync-merge,trash,tile-merge,same-fact,export-write,export-read}.ts`, `app/src/ui/screens/Dashboard.svelte` and its new component.

## Consequences

- A change to sync, trash, merge or export touches its own file; `store.ts` keeps the schema setup, tiles and events.
- New code goes in the module of its subject, not in `store.ts`.
