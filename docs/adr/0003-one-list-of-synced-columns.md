# 0003. One list of synced columns, checked on both sides

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-3` (`audit/architecture.md`), ADR 0001

## Context

A synced column is declared by hand in about twelve places, in TypeScript, Rust and SQL: the two migration dialects, the server's `columns()`, the server export's own column list and `export_schema.sql`, the app's `COLUMNS`, `DATA_SCHEMA`, `ADDED_COLUMNS` and types, and the connectors that build tile rows field by field (Apple Health, Strava). Nothing checks that they agree. One missed spot drops a column from the export, the sync or an import without any error (the Apple Health importer never wrote `tags`, for example).

## Decision

- **The migrations are the source.** `docs/model-sql.py`, which already draws the SQL view of `docs/MODEL.md` from the SQLite migrations, also writes `docs/sync-columns.json`: the columns of `tile`, `tile_field`, `event`, `attachment`, `source_look` and `purge`, without the server-only `user_id` and `server_seq`. CI fails when it is stale.
- **Both sides test against it.** Server: `columns()`, the tables of every backend (SQLite, and PostgreSQL when `LIFELOG_TEST_PG` is set) and the export file. App: `COLUMNS`, the attachment, look and purge lists, `ADDED_COLUMNS`, and the local tables of a new database.
- **Connectors stop listing columns.** `db::server_row(table, created_at, updated_at, values)` starts from every column empty and sets the stamps; a connector gives only what it means. The server export reads `column_names()` instead of its own copy of the lists.

## Options considered

- **A parity test only** (chosen, with the helper). Small, catches every drift at the next test run, keeps each side's code as it is.
- **Generating the TypeScript and Rust lists from one schema file** (`build.rs`, a Vite plugin). Removes the lists themselves, but adds a code generator on each side and a build dependency on a shared file for every Nix build. Worth it only if columns keep coming faster than the tests catch them.
- **Reading `sync-columns.json` at build time in the app.** Same coupling of the Nix builds to `docs/`, for little gain over the test.

## How

- `docs/model-sql.py`: `sync_columns()`, written and checked with the Mermaid block.
- `server/src/db.rs`: `column_names`, `server_row`; `server/src/export.rs` uses `column_names`; `connectors/health` and `connectors/strava` use `server_row`.
- Tests: `server/tests/schema.rs`, `app/src/lib/db/sync-columns.test.ts`.
- Docs: `docs/MODEL.md`.

## Consequences

- Adding a synced column: write both migrations, run `python3 docs/model-sql.py`, then the tests name every list that still lacks it (server `columns()`, app `COLUMNS` and `ADDED_COLUMNS`, the export schema). TypeScript types are not checked; the compiler and the screen tests catch their use.
- `ADDED_COLUMNS` and the app's local schema are not generated: an older local database is still upgraded by the app itself (ADR 0001 refills those columns from the server).

## Progress

- [x] Generated list, tests on both sides, `server_row`
