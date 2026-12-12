import type { Store } from '@app/lib/db/store';
import type { Row } from '@app/lib/types';
import { META_KEY, readHealthSource, type HealthImportSummary, type HealthItem } from './plan';

const nowIso = () => new Date().toISOString();

/**
 * Brings entries read from an Apple Health export into a tile. An entry is recognised by
 * its id (derived from the sample, see `health/plan.ts`): importing the same file again adds
 * nothing, a newer export adds only what is new, and a sample the file now reads
 * differently updates its entry. Entries in the trash or erased for good stay out. With
 * `dryRun` nothing is written: the summary says what would happen.
 */
export function importHealth(store: Store, tileId: string, items: HealthItem[], dryRun = false): HealthImportSummary {
  const tile = store.liveTile(tileId);
  const sum: HealthImportSummary = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
  const seen = new Set<string>();
  // Samples already in this tile, by origin, read once (a lookup per item would scan the
  // whole tile each time: minutes for a big export).
  let byOrigin: Map<string, string> | null = null;
  const origins = () => {
    if (!byOrigin) {
      byOrigin = new Map();
      for (const r of store.sql.all<{ id: string; k: string; u: string }>(
        `SELECT id, json_extract(source, '$.health') AS k, json_extract(source, '$.uid') AS u FROM event WHERE tile_id = ? AND source IS NOT NULL`,
        [tileId],
      )) {
        if (r.k != null && r.u != null) byOrigin.set(`${r.k}\n${r.u}`, r.id);
      }
    }
    return byOrigin;
  };
  store.tx(() => {
    for (const it of items) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      let [row] = store.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
      // An entry moved here by a merge keeps its old id: recognise it by the sample it comes from.
      if (!row) {
        const movedId = origins().get(`${it.key}\n${it.uid}`);
        if (movedId) [row] = store.sql.all<Row>('SELECT * FROM event WHERE id = ?', [movedId]);
      }
      const source = JSON.stringify({ health: it.key, uid: it.uid, h: it.hash });
      const measures = it.measures ? JSON.stringify(it.measures) : null;
      if (!row) {
        if (store.sql.all('SELECT 1 FROM purge WHERE id = ?', [it.id]).length) {
          sum.skipped++;
          continue;
        }
        sum.added++;
        if (!dryRun) {
          store.upsert('event', {
            id: it.id,
            tile_id: tileId,
            occurred_at: it.start,
            tz_offset: it.tz_offset,
            measures,
            note: it.note,
            ended_at: it.end,
            source,
            created_at: nowIso(),
            updated_at: store.hlc.now(),
            deleted_at: null,
            device_id: store.deviceId,
          });
        }
        continue;
      }
      if (row.deleted_at) {
        sum.skipped++;
        continue;
      }
      if (readHealthSource(row.source as string | null)?.h === it.hash) {
        sum.unchanged++;
        continue;
      }
      sum.updated++;
      if (!dryRun) {
        store.upsert('event', {
          ...row,
          occurred_at: it.start,
          tz_offset: it.tz_offset,
          measures,
          ended_at: it.end,
          source,
          updated_at: store.hlc.now(),
          device_id: store.deviceId,
        });
      }
    }
  });
  return sum;
}

/** What the store runs for `importFrom('health', …)`. */
export const importItems = importHealth;

/** The meta the store restores when a merge is undone. */
export const mergeMeta = [META_KEY];

/** Apple Health rules that pointed at a merged tile now point at the target. */
export function onMerge(store: Store, targetId: string, mapping: Map<string, Record<string, string | null>>): void {
  const raw = store.getMeta(META_KEY);
  if (!raw) return;
  let rules: Record<string, { tile: string | null; fields?: Record<string, string | null> }>;
  try {
    rules = JSON.parse(raw);
  } catch {
    return;
  }
  let changed = false;
  for (const r of Object.values(rules)) {
    const dest = r.tile ? mapping.get(r.tile) : undefined;
    if (!dest || !r.tile) continue;
    r.tile = targetId;
    r.fields = Object.fromEntries(
      Object.entries(r.fields ?? {}).map(([slot, fid]) => [slot, fid ? (dest[fid] ?? null) : null]),
    );
    changed = true;
  }
  if (changed) store.setMeta(META_KEY, JSON.stringify(rules));
}
