# 0004. Deduplication and origin groups read from the manifests

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-4` (`audit/architecture.md`), ADR 0002 (origin groups)

## Context

The server merges duplicates "following the manifests", but its SQL picked candidates with hard-coded keys (`"trace"`, `"health"`) and only scanned tiles holding a trace entry. A new connector declaring `dedupe: {group: "outing"}` (Garmin, Withings) would never have been deduplicated, and no test would have failed. The app had the same pattern: `originSamples` grouped sources with hard-coded keys (`forge`, `feed`, `cal`, `health`), and `originGroup` (ADR 0002) did too.

## Decision

- **Server**: `manifest::deduped()` lists the connectors that have a `dedupe` rule, each with a necessary SQL condition built from the `has` keys of its `source.match`. The server reads, per connector, the tiles holding its entries, and scans the tiles where two connectors of one group meet (`tiles_to_scan`). The exact rule is still checked on the rows read (`kind_of`).
- **Manifests**: a new optional `source.per` lists the fields of `event.source` that tell a connector's sources apart (`forge` for a forge account; `feed`, then `cal` for a calendar).
- **App**: `originGroup` (JS) and `originGroupSql` (SQLite, from the local `source_kind` column) both read `source.per`; `originSamples` groups by it.

## Options considered

- **A server-side `source_kind` column**, like the app's generated column: exact and fast, but SQLite and PostgreSQL write JSON paths differently and it needs a migration and a backfill. The `has` condition is enough to narrow the reads.
- **Scanning every tile with sourced entries**: simple, but reads every Apple Health sample tile after each import.

## How

- `server/src/manifest.rs` (`Deduped`, `deduped_in`, `deduped`), `server/src/dedupe.rs` (`dedupe_tiles`, `source_events`, `tiles_to_scan`).
- `connectors/manifest.schema.json` (and the app's copy), `connectors/forge` and `connectors/calendar` manifests.
- `app/src/lib/connectors/manifest.ts` (`originGroupSql`), `app/src/lib/origin-group.ts`, `Store.originSamples`.
- Tests: a fake `garmin` manifest in the outing group (server), groups computed in JS and SQL agree (app).
- Docs: `docs/CONNECTORS.md`.

## Consequences

- Adding a deduplicated connector is its manifest only. A connector whose rule has no `has` key is read with `source IS NOT NULL` (slower, still correct).
- The search's origin samples now count Apple Health once per tile instead of once per type; the label was the same for all types.

## Progress

- [x] Server candidates and app origin groups from the manifests
