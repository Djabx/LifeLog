# 0031. Tags are defined in Settings and only picked elsewhere

- Status: implemented
- Date: 2026-12-16
- Related: Alex: create and delete tags in Settings > Tags, only select them on tiles; chosen on a decision card ("Seulement choisir"); builds on ADR 0030

## Context

A tag only existed as a string on tiles, so it appeared by typing it in a tile form or in the Organize dialog, and it vanished with its last tile. Typing allowed typos and near-duplicates, and a tag could not be prepared before use.

## Decision

Settings > Tags is the only place that creates a tag (a name field) and deletes one (as before, with its removal from the tiles). The tile form and the Organize "Tag" dialog list the existing tags as toggle chips and cannot invent one; they link to Settings > Tags. A tag that exists without a tile stays in Settings and in those pickers, but gets no chip on the home screen until a tile carries it. The tags that a data source adds (Commits, Steam, Apple Health, Strava, Lichess…) are unchanged: they are put on the tiles by the app and so exist as soon as a tile carries them.

The tag definition is the `tag_order` row of ADR 0030, which gains `name` (display case) and `deleted` (0/1). A row is never erased by the sync, so deleting a tag marks its row `deleted` and creating it again revives the row; renaming moves the row (the new name takes the old place). Tags used by tiles and with no row keep working as before.

## Options considered

- A new `tag` table: one more synced table for what `tag_order` already holds.
- Free typing kept next to the picker: keeps the typo problem Alex wants to remove.

## How

Migration `0029_tag_order_name_deleted` (SQLite, PostgreSQL), `server/src/db.rs` validation, `docs/MODEL.md`, `docs/sync-columns.json`; app: `TAG_ORDER_ADDED` columns, `Store.tagRows/createTag/renameTag/deleteTag`, `definedTags`, `TagInput` and `TagDialog` as pickers, create form in `TagsManager`. Tests: server API, store, domain, forms, dashboard, Settings.

## Consequences

Not in the export file (like the order): a restore brings back the tags that tiles hold, not the empty ones. An older client ignores the new columns and keeps free typing.

## Progress

- [x] migration, sync, Settings create/delete, pickers, tests, docs
