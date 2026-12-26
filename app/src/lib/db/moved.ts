/** Finding the events that came with a merged tile: they keep the id that the other tile gave them (ADR 0063, ADR 0066). */
import type { Row } from '../types';
import type { Store } from './store';

/**
 * Finds an event of the tile by what `event.source` says of it: the value at the connector's `path` and the `uid`.
 * `uids` are those of the whole batch: the tile is read once, on the first search, and only what the batch names is
 * kept (a query per item would scan the tile each time, a map of the tile would grow with it: ADR 0074).
 */
export function finderBySource(store: Store, tileId: string, path: string, uids: string[]) {
  let ids: Map<string, string> | null = null;
  return (value: string, uid: string): Row | undefined => {
    // CASE: json_extract refuses a text that is not JSON, and SQL does not promise the order of an AND.
    ids ??= new Map(
      store.sql
        .all<{ id: string; k: string | null; u: string }>(
          `SELECT id, json_extract(source, ?) AS k, json_extract(source, '$.uid') AS u FROM event
           WHERE tile_id = ? AND CASE WHEN json_valid(source) THEN json_extract(source, '$.uid') END
             IN (SELECT value FROM json_each(?))`,
          [path, tileId, JSON.stringify(uids)],
        )
        .filter((r) => r.k != null)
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
