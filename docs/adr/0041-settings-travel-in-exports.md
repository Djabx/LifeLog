# 0041. User settings travel in exports

- Status: implemented
- Date: 2026-12-18
- Related: audit finding `ARCH-12`, ADR 0030 and 0031 (their "Consequences" are superseded), `docs/SPEC.md` 5.1

## Context

The export file is a standalone user's only backup, and the way to move from the GitHub Pages version to a self-hosted server. It carried `tile`, `tile_field` and `event`. The tag order and the tags no tile holds (`tag_order`, ADR 0030 and 0031) were never exported, and the names and icons of sources (`source_look`) were written to the readable layer only, which import ignores. Each ADR accepted its own loss; together they lose a whole Settings screen without any error.

## Decision

`source_look` and `tag_order` are data tables of the export file, with `updated_at` and `device_id`, on the app and the server, in the `.sqlite` and the `.json` (`source_looks`, `tag_orders`). Import merges them through the same last-writer rule as sync. A partial export leaves them out (they belong to the whole account).

## Options considered

- Keep them out and warn at export time: the round-trip constraint stays broken.
- Export as data tables (chosen): no new format, older files keep working, merge code already exists.

## How

- `SETTINGS_SCHEMA` (app) and `export_schema.sql` (server) create the tables in the file; the readable `source_look` of `exports/derived.sql` is gone (the data table is readable as it is).
- Readers take a table only when it has `updated_at`: a file from before has a readable `source_look` with no stamp, which is not data.
- Tests: app round-trip (SQLite and JSON, twice, partial, older files) and server round-trip.

## Consequences

A backup restores tag order, empty tags and source looks. The file grows by a few rows. Files made by this version, read by an older one, ignore the two tables.

## Progress

- [x] app and server writers and readers, tests, SPEC
