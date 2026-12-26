import type { Store } from '@app/lib/db/store';
import { finderBySource } from '@app/lib/db/moved';
import type { Row } from '@app/lib/types';
import type { LichessItem } from './io';
import { MERGED_KEY, readMerged } from './merged';

const nowIso = () => new Date().toISOString();

/**
 * Brings Lichess games or puzzles into a tile, `items` already mapped to the tile's fields
 * (`measures`) with their note. Only adds: an entry already there (also in the trash, or erased for
 * good) stays as it is, one that came with a merged tile too, so reading the same history again changes nothing.
 */
export function importLichess(
  store: Store,
  tileId: string,
  items: (Pick<LichessItem, 'id' | 'lichess' | 'uid' | 'user' | 'start' | 'tz_offset'> & {
    measures: Record<string, number> | null;
    note: string | null;
  })[],
): { added: number; unchanged: number; skipped: number } {
  store.liveTile(tileId);
  const out = { added: 0, unchanged: 0, skipped: 0 };
  const moved = finderBySource(
    store,
    tileId,
    '$.lichess',
    items.map((it) => it.uid),
  );
  store.tx(() => {
    for (const it of items) {
      const row =
        store.sql.all<Row>('SELECT deleted_at FROM event WHERE id = ?', [it.id])[0] ?? moved(it.lichess, it.uid);
      if (row) {
        out[row.deleted_at ? 'skipped' : 'unchanged']++;
        continue;
      }
      if (store.isErased(it.id)) {
        out.skipped++;
        continue;
      }
      out.added++;
      store.upsert('event', {
        id: it.id,
        tile_id: tileId,
        occurred_at: it.start,
        tz_offset: it.tz_offset,
        measures: it.measures ? JSON.stringify(it.measures) : null,
        note: it.note,
        ended_at: null,
        source: JSON.stringify({ lichess: it.lichess, uid: it.uid, user: it.user }),
        created_at: nowIso(),
        updated_at: store.hlc.now(),
        deleted_at: null,
        device_id: store.deviceId,
      });
    }
  });
  return out;
}

/** What the store runs for `importFrom('lichess', …)`. */
export const importItems = importLichess;

/** The meta the store restores when a merge is undone. */
export const mergeMeta = [MERGED_KEY];

/**
 * Remembers where merged tiles went. The account that fills one of them is kept in this browser, out of the
 * database's reach: it looks here when its tile is gone (`tileFor` in `account.ts`, ADR 0067).
 */
export function onMerge(store: Store, targetId: string, mapping: Map<string, Record<string, string | null>>): void {
  const merged = readMerged(store.getMeta(MERGED_KEY));
  for (const [id, fields] of mapping)
    merged[id] = { tile: targetId, from: Object.keys(fields), fields: Object.values(fields) };
  store.setMeta(MERGED_KEY, JSON.stringify(merged));
}
