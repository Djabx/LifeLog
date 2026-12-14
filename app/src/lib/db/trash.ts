/** The trash: what is deleted stays `TRASH_DAYS` days and can be restored, then it is erased for good with a purge row that syncs the erasure. */
import { PURGE_TABLES } from './schema';
import { nowIso, LEGACY_PURGED_NAME, TRASH_DAYS, toEvent, type DeletedEvent } from './common';
import type { Row, Tile } from '../types';
import type { Store } from './store';

/** Trash: deleted tiles, newest first. */
export function listDeletedTiles(store: Store): (Tile & { event_count: number })[] {
  return store.sql.all<Tile & { event_count: number }>(
    `SELECT t.*, (SELECT COUNT(*) FROM event e WHERE e.tile_id = t.id AND e.deleted_at = t.deleted_at) AS event_count
     FROM tile t WHERE t.deleted_at IS NOT NULL AND t.name <> ? ORDER BY t.deleted_at DESC`,
    [LEGACY_PURGED_NAME],
  );
}

/** Trash: events deleted one by one (their tile still exists). */
export function listDeletedEvents(store: Store): DeletedEvent[] {
  return store.sql
    .all<Row>(
      `SELECT e.*, t.name AS tile_name, t.icon AS tile_icon FROM event e JOIN tile t ON t.id = e.tile_id
       WHERE e.deleted_at IS NOT NULL AND t.deleted_at IS NULL ORDER BY e.deleted_at DESC, e.updated_at DESC`,
    )
    .map((r) => toEvent(r) as DeletedEvent);
}

/**
 * Physically erases a row (and, for a tile, its fields and events).
 * Only its id is recorded in `purge`, to propagate the erasure.
 */
export function erase(store: Store, tbl: (typeof PURGE_TABLES)[number], id: string): void {
  store.tx(() => {
    store.sql.run(
      `INSERT INTO purge (id, tbl, updated_at, device_id, lifted) VALUES (?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, device_id = excluded.device_id, lifted = 0
       WHERE purge.lifted = 1`,
      [id, tbl, store.hlc.now(), store.deviceId],
    );
    store.applyPurge(tbl, id);
  });
}

export function applyPurge(store: Store, tbl: string, id: string): void {
  if (tbl === 'tile') {
    store.sql.run('DELETE FROM event WHERE tile_id = ?', [id]);
    store.sql.run('DELETE FROM tile_field WHERE tile_id = ?', [id]);
    store.sql.run('DELETE FROM tile WHERE id = ?', [id]);
  } else if (tbl === 'tile_field' || tbl === 'event' || tbl === 'attachment') {
    store.sql.run(`DELETE FROM ${tbl} WHERE id = ?`, [id]);
  }
}

/** Permanently deletes a tile from the trash, with its fields and events. */
export function purgeTile(store: Store, id: string): void {
  const [t] = store.sql.all<Row>('SELECT id FROM tile WHERE id = ? AND deleted_at IS NOT NULL', [id]);
  if (t) store.erase('tile', id);
}

/** Permanently deletes an event from the trash. */
export function purgeEvent(store: Store, id: string): void {
  const [e] = store.sql.all<Row>('SELECT id FROM event WHERE id = ? AND deleted_at IS NOT NULL', [id]);
  if (e) store.erase('event', id);
}

/**
 * Permanently deletes what has stayed in the trash for more than `days` days:
 * tiles, events and measure fields removed from a tile.
 */
export function purgeExpiredTrash(store: Store, days = TRASH_DAYS, now = Date.now()): number {
  return store.purgeTrash(new Date(now - days * 86_400_000).toISOString());
}

/**
 * Empties the trash at once: everything deleted is erased for good.
 * With `tileId`, only that tile's trash (its events and removed fields).
 */
export function emptyTrash(store: Store, tileId?: string): number {
  return store.purgeTrash(null, tileId);
}

/** Erases what has been in the trash since before `limit` (everything, if `limit` is null). */
export function purgeTrash(store: Store, limit: string | null, tileId?: string): number {
  const before = (limit === null ? '' : ' AND deleted_at < ?') + (tileId ? ' AND tile_id = ?' : '');
  const args = [...(limit === null ? [] : [limit]), ...(tileId ? [tileId] : [])];
  let n = 0;
  store.tx(() => {
    const tiles = tileId
      ? []
      : store.sql.all<{ id: string }>(`SELECT id FROM tile WHERE (deleted_at IS NOT NULL${before}) OR name = ?`, [
          ...args,
          LEGACY_PURGED_NAME,
        ]);
    for (const { id } of tiles) store.erase('tile', id);
    for (const tbl of ['event', 'tile_field'] as const) {
      const rows = store.sql.all<{ id: string }>(`SELECT id FROM ${tbl} WHERE deleted_at IS NOT NULL${before}`, args);
      for (const { id } of rows) store.erase(tbl, id);
      n += rows.length;
    }
    n += tiles.length;
  });
  return n;
}

/**
 * Restores a deleted tile, with the fields and events deleted at the same time
 * (same deleted_at). Events deleted one by one earlier stay deleted.
 * The rows get a new timestamp: the restore wins the merge and syncs.
 */
export function restoreTile(store: Store, id: string): void {
  const [t] = store.sql.all<Row>('SELECT * FROM tile WHERE id = ? AND deleted_at IS NOT NULL', [id]);
  if (!t) return;
  const at = t.deleted_at;
  store.tx(() => {
    store.upsert('tile', store.stamp(t, { deleted_at: null }));
    for (const table of ['tile_field', 'event'] as const) {
      for (const r of store.sql.all<Row>(`SELECT * FROM ${table} WHERE tile_id = ? AND deleted_at = ?`, [id, at])) {
        store.upsert(table, store.stamp(r, { deleted_at: null }));
      }
    }
  });
}

export function deleteEvent(store: Store, id: string): void {
  const [r] = store.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [id]);
  if (!r) return;
  store.upsert('event', store.stamp(r, { deleted_at: nowIso() }));
}

/** Restores a deleted event (if its tile is not itself in the trash). */
export function restoreEvent(store: Store, id: string): void {
  const [r] = store.sql.all<Row>(
    `SELECT e.* FROM event e JOIN tile t ON t.id = e.tile_id
     WHERE e.id = ? AND e.deleted_at IS NOT NULL AND t.deleted_at IS NULL`,
    [id],
  );
  if (!r) return;
  store.upsert('event', store.stamp(r, { deleted_at: null }));
}
