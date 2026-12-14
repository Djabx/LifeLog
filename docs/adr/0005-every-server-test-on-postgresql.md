# 0005. Every server test also runs on PostgreSQL

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-5` (`audit/architecture.md`)

## Context

Storage is pluggable (SQLite, PostgreSQL), but only the tests written with `backends()` (API, attachments, links, webhooks, Health, Strava) ran on PostgreSQL. The live connectors (calendar, forge, Lichess, Steam), the engine, the generic accounts code, auth and export always ran on SQLite, and nothing checked that the two migration dialects make the same schema. Alex's own server runs on PostgreSQL.

## Decision

- `tests/common`: with `LIFELOG_TEST_DB=pg`, `state_with` (the helper nearly every test uses) opens a **new PostgreSQL database per state** (`lifelog_t_<uuid>` on the server of `LIFELOG_TEST_PG`), so that tests running at the same time never see each other's rows, as with their own SQLite file. `backends()` also gets a fresh database.
- CI runs the whole server suite a second time in a `server-postgres` job with `LIFELOG_TEST_DB=pg` (no coverage, in parallel with the SQLite job).
- `tests/schema.rs` compares every table and column made by the two dialects.

## Options considered

- **A CI job with the switch** (chosen): no test rewritten, one more job running in parallel.
- **Every helper returning both backends**: doubles every local run and every test body's loop.
- **One shared PostgreSQL database**: tests that read "every account" (the engine's loop) see other tests' rows and fail at random.

## How

`server/tests/common/mod.rs` (`fresh_pg`, `state_with_http`, `backends`), `server/tests/schema.rs`, `.github/workflows/ci.yml`, `README.md` (Development).

## Consequences

- Every path, including those a new connector goes through, runs on both databases in CI. The whole suite passed on PostgreSQL the first time, so no fix was needed.
- Locally, `LIFELOG_TEST_DB=pg cargo test` leaves `lifelog_t_…` databases behind; drop them when you like (CI throws its server away).
- The test role needs `CREATEDB` (the CI one is the container's superuser).

## Progress

- [x] Switch, CI job, schema comparison
