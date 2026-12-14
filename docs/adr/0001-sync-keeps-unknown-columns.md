# 0001. Sync keeps the columns a writer does not know

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-1` (`audit/architecture.md`)

## Context

Sync is last-writer-wins per row: the newest `updated_at` replaces the whole row. Each side writes every column it knows, and an absent column is stored as `NULL`. Two cases lose data without any error:

1. **An older app** (a PWA still cached, or a device offline for weeks) edits a tile. Its local table has no `tags`, `pinned`, `hide_log`…, so its row carries none of them; the server and then every device store `NULL` in their place.
2. **An app that has just upgraded** adds the new columns to its local tables, empty. Rows it pulled while it was older (the values were dropped on the way in) or edited while it was older (and not pushed yet) now hold `NULL` in the new columns, and the next edit or push sends that `NULL` with a newer `updated_at`.

New synced columns are added often (thirteen in `ADDED_COLUMNS` so far), so each feature widens the gap. File import already refuses newer files; only sync is affected.

## Decision

An absent column means "unchanged", not `NULL`:

- **Server and app merge**: when an incoming row replaces a stored one, only the columns present in the incoming row are written; the others keep their stored value. A new row still gets `NULL` (or the column default) for what it lacks.
- **App upgrade**: when the app adds columns to its local tables, it remembers them (`meta.refill`). Before its next push it pulls everything again from the start and, for those columns only, fills the local `NULL` values with the server's, whatever the `updated_at`. The push then carries complete rows.

## Options considered

- **(a) Version gate**: the server sends its schema version and an older app stops pushing until it updates. Small, but it only covers case 1; case 2 still loses data after the update, and an app that cannot update (offline, Pages) stops syncing.
- **(b) Absent means unchanged, plus a refill after an upgrade** (chosen). Covers both cases without blocking anyone, needs no version number to keep in step, and also protects a newer app against an older server, and an import of an older export file.
- **(c) Per-column last-writer-wins** (one timestamp per column). Exact, but changes the sync model, the tables and the export format: too large for the gain.
- **Storing unknown columns in an `extra` JSON column** so that an older app sends them back. Not needed once absent means unchanged.

## How

- `server/src/db.rs`: `apply_with` builds the `DO UPDATE SET` list from the columns present in the raw row.
- `app/src/lib/db/store.ts`: `upsert` takes the columns to update; `merge` passes the present ones; `merge(…, { fill })` fills local `NULL`s of the given columns; the constructor records the columns it adds in `meta.refill`.
- `app/src/lib/sync/client.ts`: if a refill is pending, pull from cursor 0 with `fill` before pushing, then clear it.
- `attachment` and `source_look` follow the same rule on merge. No synced column was ever added to them (`ATTACHMENT_ADDED` holds local bookkeeping columns that the sync fills itself), so they need no refill yet; a synced column added to them later must be recorded for the refill as well.
- Tests: server (absent column kept on update, `NULL` on insert), app store (merge keeps absent columns, refill recorded and applied), sync client (refill before push).
- Docs: `docs/SPEC.md` sync section.

## Consequences

- A writer can no longer clear a column by leaving it out: it must send `null` explicitly. Both the app and the server always send every column they know, so nothing relies on that.
- After an upgrade that adds a synced column, the first sync downloads every row once (in pages of 1000). This is rare and bounded by the data on the server.
- Edge case: a column the user cleared on the upgraded device before its first sync is filled again with the server's value. Accepted: the window is a few seconds in normal use.
- A server older than this change still writes `NULL` for columns an app sends that it does not know; nothing can fix servers already deployed, and in server mode the app and the server ship together.

## Progress

- [x] Absent column kept on the server and in the app, refill after upgrade (PR for `ARCH-1`)
