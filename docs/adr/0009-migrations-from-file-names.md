# 0009. Migrations found from their file names, run whole, with a checksum

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-9` (`audit/architecture.md`)

## Context

The server listed its migrations by hand in two arrays, took the version from the array index (not the file number), split each file on `;` (a `;` in a string literal or a trigger body broke it), kept no checksum of what it applied, and nothing checked that both dialects had the same numbered files. `docs/model-sql.py` globs the files, so the documentation could show a migration the server never ran. The app's local schema could only add columns (`ADDED_COLUMNS`), with no versioned place for a table rebuild, a backfill, a rename or an index.

## Decision

- **Server**: `build.rs` finds `migrations/{postgres,sqlite}/NNNN_*.sql`, fails the build when the two sets of file names differ or the numbers are not 1, 2, 3… without a gap, and generates the lists (`db::PG_MIGRATIONS`, `db::SQLITE_MIGRATIONS`, with version, name and SQL). Each file runs whole with `sqlx::raw_sql` inside one transaction. `lifelog_migrations` gains a `checksum` column (SHA-256 of the file, added to existing tables); rows applied before checksums existed take the checksum of the file as it is now, and a file whose checksum changed after it was applied is logged as a warning, not run again and not an error, because migrations were edited in place on purpose during breaking releases (the README says to recreate the database then).
- **App**: `db/upgrades.ts` holds numbered steps (`UPGRADES`) run once each, in a transaction, after the schema and the added columns; `PRAGMA user_version` remembers the last one. A step is harmless on a database that never needed it. The two existing ad-hoc steps (rebuild of an old `purge` table, `purge.lifted`) become steps 1 and 2.

## Options considered

- **sqlx's own migrator** (`sqlx::migrate!`): one directory per database kind and its own table and checksums that fail on an edited file; switching would mean converting every deployed database's `lifelog_migrations`.
- **Failing on a changed checksum**: right for a project that never edits applied files, but this one did, deliberately; a warning tells without locking a server out.

## How

`server/build.rs`, `server/src/db.rs`, `server/tests/migrations.rs`, `app/src/lib/db/upgrades.ts` (+ test), `app/src/lib/db/store.ts`, `docs/SPEC.md`.

## Consequences

- A new migration is one file per dialect with the next number, without BEGIN/COMMIT of its own (the runner opens the transaction); forgetting one dialect or a number, or adding a transaction statement, fails the build.
- A local change that is not a new column goes in `UPGRADES` with the next version.
