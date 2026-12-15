# 0015. An imported SQLite file is untrusted

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-3 (`audit/security.md`)

## Context

Importing a `.lifelog.sqlite` file makes the server open it. For files of version 1 the server drops the file's views by name with `DROP VIEW "{name}"`, the name being read from the file. A view named `v"; ATTACH DATABASE '/x' AS p; ...` ran its own statements (proved by a test: it created a file chosen by the uploader). The file was also opened read-write with the default pragmas and any number of schema objects.

## Decision

- Names built into SQL are quoted by one helper (`quote_ident`: double quotes, inner quotes doubled).
- The copy is opened by `open_untrusted`: `PRAGMA trusted_schema = OFF` (views and triggers of the file cannot call functions with side effects), `PRAGMA max_page_count` (the copy cannot grow while we ALTER it), and a file with more than 500 schema objects is refused as "not a LifeLog export" (an export has about 30).
- The request body stays capped at 64 MB (`DefaultBodyLimit`).

## Options considered

- Opening the copy read-only: not possible, the version-1 upgrade renames tables and columns in the copy.
- Skipping views whose name is not `[A-Za-z0-9_]+`: simpler, but would leave odd but legitimate names in the way; quoting is the right fix and the pragmas add depth.

## How

`server/src/export.rs`; tests in `server/tests/export.rs` (the injection test fails on the old code, the schema-size test, existing version-1 import). `docs/SPEC.md` (import endpoint).

## Consequences

No change for real exports. Files with an unusual number of objects are refused.

## Progress

- [x] quoting, pragmas, cap, tests
