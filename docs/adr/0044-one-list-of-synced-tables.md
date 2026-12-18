# 0044. One list of synced tables

- Status: implemented
- Date: 2026-12-18
- Related: audit finding `ARCH-15`, ADR 0003

## Context

ADR 0003 checks the synced columns, but the list of synced tables was written by hand about ten times, and `SYNC_TABLES` meant two things: the three tables of the data in the app, six tables on the server. Adding `tag_order` took edits in the push order, the merge (three lists), the local clock, the server's pull loop and `ChangeSet`. A missed one made a table silently not push, not pull or not count.

## Decision

The app has two lists in `schema.ts`: `DATA_TABLES` (what a partial export filters; was `SYNC_TABLES`) and `SYNCED_TABLES` (every synced table in the order the server applies them), read by the push order, the merge, the page cursor and the local clock. The server's `SYNC_TABLES` plus `purge` is the one list of its pull loop. A test on each side requires them to equal the keys of `docs/sync-columns.json`; the server test also checks that every table is a field of `ChangeSet` that is counted and read.

## Consequences

A table added in the migrations and the JSON file fails both tests until each side lists it. The per-table code (merge rules, sanitising) is still written by hand: only the lists are shared.

## Progress

- [x] lists, tests
