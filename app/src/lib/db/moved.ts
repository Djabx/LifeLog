/** Finding the events that came with a merged tile: they keep the id that the other tile gave them (ADR 0063, ADR 0066). */
import type { Row } from '../types';
import type { Store } from './store';

/**
 * Finds an event of the tile by what `event.source` says of it: the value at the connector's `path` and the `uid`. The
 * tile is read once, on the first search (a query per item would scan it each time: minutes for a big import).
 */
export function finderBySource(store: Store, tileId: string, path: string) {
  let ids: Map<string, string> | null = null;
  return (value: string, uid: string): Row | undefined => {
    ids ??= new Map(
      store.sql
        .all<{ id: string; k: string; u: string }>(
          `SELECT id, json_extract(source, ?) AS k, json_extract(source, '$.uid') AS u FROM event
           WHERE tile_id = ? AND json_valid(source)`,
          [path, tileId],
        )
        .filter((r) => r.k != null && r.u != null)
        .map((r) => [`${r.k}\n${r.u}`, r.id]),
    );
    const id = ids.get(`${value}\n${uid}`);
    return id === undefined ? undefined : store.sql.all<Row>('SELECT * FROM event WHERE id = ?', [id])[0];
  };
}

/** Every tile this device knows, including those in the trash and those erased for good. */
export function allTileIds(store: Store): string[] {
  return store.sql
    .all<{ id: string }>(`SELECT id FROM tile UNION SELECT id FROM purge WHERE tbl = 'tile'`)
    .map((r) => r.id);
}
