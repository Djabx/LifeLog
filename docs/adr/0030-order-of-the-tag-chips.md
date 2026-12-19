# 0030. The order of the tag chips is a synced table

- Status: implemented
- Date: 2026-12-16
- Related: Alex: the home chips cannot be reordered; chosen on a decision card: synced, the same order everywhere

## Context

The home chips follow the order in which tags first appear among the tiles. The bar scrolls on one line, so its length is not the problem; the order is, and the user cannot change it.

## Decision

A synced table `tag_order(id, position, updated_at, device_id)`, one row per tag name (lowercase), joins the sync like `source_look`: last writer wins per row, never exported, never erased. The chips and Settings > Tags sort by it; a tag with no row comes after the placed ones in the order it first appears, so a new tag needs nothing. Moving a tag in Settings writes the whole list, so positions stay a clean 0..n. Renaming a tag carries its place; rows of deleted tags are harmless and are left.

## Options considered

- Device-local order (localStorage): no model change, but to redo on every device.
- Rows of `source_look` (id `tag:<name>`) or one row holding a JSON list: no migration, but `source_look` is the look of a source, its name is clipped to 60 characters, and one row means one writer wins the whole list.
- A `position` column on `tile`: a tag belongs to several tiles.

## How

Migrations `0028_tag_order` (SQLite, PostgreSQL), `server/src/db.rs` (sync tables, columns, validation), `docs/MODEL.md` and `docs/sync-columns.json` (generated); app: `TAG_ORDER_COLUMNS`, local table, merge, `Store.tagOrder/setTagOrder`, `tagNames(tiles, order)`, ↑/↓ in `TagsManager`. Tests: server API sync and refusal, schema parity, store, domain, Settings.

## Consequences

Not in the export file: a backup restores tags but not their order. Older clients ignore the table. Drag and drop in Settings could replace the arrows later.

## Progress

- [x] table, sync, chips, Settings, tests, docs
