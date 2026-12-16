/** Sync with the server: the local changes to push (in pages), merging what was pulled (last writer wins per row, ADR 0001), and erasures. */
import {
  ATTACHMENT_COLUMNS,
  COLUMNS,
  PURGE_COLUMNS,
  SOURCE_LOOK_COLUMNS,
  SYNC_TABLES,
  TAG_ORDER_COLUMNS,
} from './schema';
import { sanitizeAttachment, sanitizePurge, sanitize } from './export-read';
import { MAX_LOOK_NAME, MAX_LOOK_ICON, clip } from './common';
import type { ChangeSet, MergeSummary, ErasedGroup, Row } from '../types';
import type { Store } from './store';

/** Rows modified after an HLC timestamp (excluded), for sync. */
export function changesSince(store: Store, hlc: string): ChangeSet {
  const out = store.dataSince(hlc);
  out.purge = store.sql.all<Row>('SELECT * FROM purge WHERE updated_at > ? ORDER BY updated_at', [hlc]);
  out.attachment = store.sql.all<Row>(
    `SELECT ${ATTACHMENT_COLUMNS.join(', ')} FROM attachment WHERE updated_at > ? ORDER BY updated_at`,
    [hlc],
  );
  out.source_look = store.sql.all<Row>(
    `SELECT ${SOURCE_LOOK_COLUMNS.join(', ')} FROM source_look WHERE updated_at > ? ORDER BY updated_at`,
    [hlc],
  );
  out.tag_order = store.sql.all<Row>(
    `SELECT ${TAG_ORDER_COLUMNS.join(', ')} FROM tag_order WHERE updated_at > ? ORDER BY updated_at`,
    [hlc],
  );
  return out;
}

/**
 * The local changes after `hlc`, oldest first, about `limit` rows at a time: every row of
 * the page's last timestamp comes with it, so `upTo` can be saved and the next page starts
 * right after it. The sync pushes page by page and never holds every change at once.
 */
export function changesPage(
  store: Store,
  hlc: string,
  limit: number,
): { changes: ChangeSet; upTo: string; more: boolean } {
  const tables = [...SYNC_TABLES, 'purge', 'attachment', 'source_look', 'tag_order'] as const;
  const stamps: string[] = [];
  for (const t of tables)
    for (const r of store.sql.all<{ u: string }>(
      `SELECT updated_at AS u FROM ${t} WHERE updated_at > ? ORDER BY updated_at LIMIT ?`,
      [hlc, limit + 1],
    ))
      stamps.push(r.u);
  stamps.sort();
  const more = stamps.length > limit;
  const upTo = stamps[Math.min(limit, stamps.length) - 1] ?? hlc;
  const cols: Record<(typeof tables)[number], string> = {
    tile: COLUMNS.tile.join(', '),
    tile_field: COLUMNS.tile_field.join(', '),
    event: COLUMNS.event.join(', '),
    purge: '*',
    attachment: ATTACHMENT_COLUMNS.join(', '),
    source_look: SOURCE_LOOK_COLUMNS.join(', '),
    tag_order: TAG_ORDER_COLUMNS.join(', '),
  };
  const changes = {} as ChangeSet;
  for (const t of tables)
    changes[t] = store.sql.all<Row>(
      `SELECT ${cols[t]} FROM ${t} WHERE updated_at > ? AND updated_at <= ? ORDER BY updated_at`,
      [hlc, upTo],
    );
  return { changes, upTo, more };
}

export function dataSince(store: Store, hlc: string): ChangeSet {
  const out = {} as ChangeSet;
  for (const t of SYNC_TABLES) {
    out[t] = store.sql.all<Row>(`SELECT ${COLUMNS[t].join(', ')} FROM ${t} WHERE updated_at > ? ORDER BY updated_at`, [
      hlc,
    ]);
  }
  return out;
}

/** Greatest HLC timestamp known locally. */
export function maxHlc(store: Store): string {
  let max = '';
  for (const t of [...SYNC_TABLES, 'purge', 'attachment', 'source_look', 'tag_order']) {
    const [r] = store.sql.all<{ m: string | null }>(`SELECT max(updated_at) AS m FROM ${t}`);
    if (r?.m && r.m > max) max = r.m;
  }
  return max;
}

/** Columns added to the local tables since the last sync, as `table.column` (ADR 0001). */
export function refill(store: Store): string[] {
  const raw = store.getMeta('refill');
  return raw ? (JSON.parse(raw) as string[]) : [];
}

export function setRefill(store: Store, cols: string[]): void {
  store.setMeta('refill', JSON.stringify(cols));
}

/**
 * Merges rows that came from elsewhere (file, server).
 * Rule: an incoming row replaces the local one if its updated_at is greater. A column the
 * incoming row leaves out keeps its local value (an older writer does not know it, ADR 0001).
 * With `fill` (`table.column`), those columns also take the incoming value where the local
 * one is empty, whatever the dates: the refill after the app added them.
 * Idempotent and commutative.
 */
export function merge(store: Store, changes: Partial<ChangeSet>, opts: { fill?: string[] } = {}): MergeSummary {
  const fill = new Set(opts.fill ?? []);
  const summary: MergeSummary = { inserted: 0, updated: 0, ignored: 0, stillDeleted: 0, byTable: {}, reasons: {} };
  const why = (reason: string) => {
    summary.reasons![reason] = (summary.reasons![reason] ?? 0) + 1;
  };
  store.tx(() => {
    // Erasures first: an erased row never comes back, even a newer one.
    const p = { inserted: 0, updated: 0, ignored: 0 };
    for (const raw of changes.purge ?? []) {
      const row = sanitizePurge(raw);
      const [known] = row ? store.sql.all<Row>('SELECT updated_at FROM purge WHERE id = ?', [row.id]) : [];
      // One row per erased id: a newer one (a lift, or an erasure again) replaces the older.
      if (!row || (known && String(known.updated_at) >= String(row.updated_at))) {
        p.ignored++;
        continue;
      }
      store.sql.run(
        `INSERT INTO purge (${PURGE_COLUMNS.join(', ')}) VALUES (${PURGE_COLUMNS.map(() => '?').join(', ')})
         ON CONFLICT(id) DO UPDATE SET ${PURGE_COLUMNS.filter((c) => c !== 'id')
           .map((c) => `${c} = excluded.${c}`)
           .join(', ')}`,
        PURGE_COLUMNS.map((c) => row[c]),
      );
      if (row.lifted !== 1) store.applyPurge(String(row.tbl), String(row.id));
      store.hlc.receive(String(row.updated_at));
      p.inserted++;
    }
    summary.byTable.purge = p;
    for (const t of SYNC_TABLES) {
      const s = { inserted: 0, updated: 0, ignored: 0 };
      for (const raw of changes[t] ?? []) {
        const row = sanitize(t, raw);
        if (!row || store.isPurged(row)) {
          s.ignored++;
          why(`${t}: ${row ? 'erased for good' : 'invalid row'}`);
          continue;
        }
        const [cur] = store.sql.all<Row & { updated_at: string; deleted_at: string | null }>(
          `SELECT * FROM ${t} WHERE id = ?`,
          [row.id],
        );
        if (cur && cur.updated_at >= String(row.updated_at)) {
          const filled = COLUMNS[t].filter(
            (c) => fill.has(`${t}.${c}`) && cur[c] == null && row[c] != null && c in raw,
          );
          if (filled.length) {
            store.sql.run(`UPDATE ${t} SET ${filled.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
              ...filled.map((c) => row[c]),
              String(row.id),
            ]);
            s.updated++;
            continue;
          }
          s.ignored++;
          why(`${t}: already here`);
          if (t === 'tile' && cur.deleted_at && !row.deleted_at) summary.stillDeleted++;
          continue;
        }
        try {
          store.upsert(
            t,
            row,
            COLUMNS[t].filter((c) => c in raw),
          );
        } catch (e) {
          s.ignored++;
          why(`${t}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
          continue;
        }
        store.hlc.receive(String(row.updated_at));
        if (cur) s.updated++;
        else s.inserted++;
      }
      summary.byTable[t] = s;
      summary.inserted += s.inserted;
      summary.updated += s.updated;
      summary.ignored += s.ignored;
    }
    const a = store.mergeAttachments(changes.attachment ?? []);
    summary.byTable.attachment = a;
    summary.inserted += a.inserted;
    summary.updated += a.updated;
    summary.ignored += a.ignored;
    const l = store.mergeSourceLooks(changes.source_look ?? []);
    summary.byTable.source_look = l;
    summary.inserted += l.inserted;
    summary.updated += l.updated;
    summary.ignored += l.ignored;
    const o = store.mergeTagOrders(changes.tag_order ?? []);
    summary.byTable.tag_order = o;
    summary.inserted += o.inserted;
    summary.updated += o.updated;
    summary.ignored += o.ignored;
  });
  return summary;
}

/** Looks from the sync: the newest write wins, like any other row. */
export function mergeSourceLooks(store: Store, rows: Row[]): { inserted: number; updated: number; ignored: number } {
  const s = { inserted: 0, updated: 0, ignored: 0 };
  for (const raw of rows) {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const at = typeof raw.updated_at === 'string' ? raw.updated_at : '';
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? clip(v.trim(), max) : null);
    if (!id || id.length > 100 || !at) {
      s.ignored++;
      continue;
    }
    const [cur] = store.sql.all<{ updated_at: string }>('SELECT updated_at FROM source_look WHERE id = ?', [id]);
    if (cur && cur.updated_at >= at) {
      s.ignored++;
      continue;
    }
    store.sql.run(
      `INSERT INTO source_look (${SOURCE_LOOK_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, updated_at = excluded.updated_at, device_id = excluded.device_id`,
      [id, text(raw.name, MAX_LOOK_NAME), text(raw.icon, MAX_LOOK_ICON), at, text(raw.device_id, 100) ?? ''],
    );
    store.hlc.receive(at);
    if (cur) s.updated++;
    else s.inserted++;
  }
  return s;
}

/** The places of the tags from the sync: the newest write wins, like any other row. */
export function mergeTagOrders(store: Store, rows: Row[]): { inserted: number; updated: number; ignored: number } {
  const s = { inserted: 0, updated: 0, ignored: 0 };
  for (const raw of rows) {
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const at = typeof raw.updated_at === 'string' ? raw.updated_at : '';
    const position = typeof raw.position === 'number' && Number.isInteger(raw.position) ? raw.position : -1;
    const deleted = raw.deleted === 1 ? 1 : raw.deleted === 0 || raw.deleted == null ? 0 : -1;
    const name = typeof raw.name === 'string' && raw.name.trim() ? clip(raw.name.trim(), 100) : null;
    if (!id || id.length > 100 || !at || position < 0 || deleted < 0) {
      s.ignored++;
      continue;
    }
    const [cur] = store.sql.all<{ updated_at: string }>('SELECT updated_at FROM tag_order WHERE id = ?', [id]);
    if (cur && cur.updated_at >= at) {
      s.ignored++;
      continue;
    }
    store.sql.run(
      `INSERT INTO tag_order (${TAG_ORDER_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, position = excluded.position, deleted = excluded.deleted,
         updated_at = excluded.updated_at, device_id = excluded.device_id`,
      [id, name, position, deleted, at, typeof raw.device_id === 'string' ? raw.device_id.slice(0, 100) : ''],
    );
    store.hlc.receive(at);
    if (cur) s.updated++;
    else s.inserted++;
  }
  return s;
}

/**
 * Rows of attached files from the sync. The content is not here: such a row is marked as
 * held by the server only, and read from it when opened. A row whose entry is unknown or
 * erased, or that was erased itself, is ignored.
 */
export function mergeAttachments(store: Store, rows: Row[]): { inserted: number; updated: number; ignored: number } {
  const s = { inserted: 0, updated: 0, ignored: 0 };
  for (const raw of rows) {
    const row = sanitizeAttachment(raw);
    if (!row || store.isPurged({ id: row.id, tile_id: row.event_id })) {
      s.ignored++;
      continue;
    }
    const [event] = store.sql.all('SELECT 1 FROM event WHERE id = ?', [row.event_id]);
    const [cur] = store.sql.all<{ updated_at: string }>('SELECT updated_at FROM attachment WHERE id = ?', [row.id]);
    if (!event || (cur && cur.updated_at >= String(row.updated_at))) {
      s.ignored++;
      continue;
    }
    const cols = ATTACHMENT_COLUMNS;
    store.sql.run(
      `INSERT INTO attachment (${cols.join(', ')}, uploaded, held) VALUES (${cols.map(() => '?').join(', ')}, 1, 0)
       ON CONFLICT(id) DO UPDATE SET ${cols
         .filter((c) => c !== 'id' && c in raw)
         .map((c) => `${c} = excluded.${c}`)
         .join(', ')}`,
      cols.map((c) => row[c] ?? null),
    );
    store.hlc.receive(String(row.updated_at));
    if (cur) s.updated++;
    else s.inserted++;
  }
  return s;
}

/** Has the row, or its tile, been erased permanently? (also used by the connectors' importers). */
export function isPurged(store: Store, row: Row): boolean {
  const ids = [row.id, row.tile_id].filter((v): v is string => typeof v === 'string');
  return (
    store.sql.all(`SELECT 1 FROM purge WHERE lifted = 0 AND id IN (${ids.map(() => '?').join(', ')})`, ids).length > 0
  );
}

/**
 * What a file brings that was erased for good, by tile: the name, how many events, and the
 * erased ids to lift to bring it back (the tile's own, and its events').
 */
export function erasedIn(store: Store, changes: Partial<ChangeSet>): ErasedGroup[] {
  const groups = new Map<string, ErasedGroup>();
  const group = (tileId: string): ErasedGroup => {
    let g = groups.get(tileId);
    if (!g) groups.set(tileId, (g = { tile_id: tileId, name: '', events: 0, ids: [] }));
    return g;
  };
  for (const t of changes.tile ?? []) {
    const g = group(String(t.id));
    g.name = String(t.name ?? '');
    if (store.isErased(String(t.id))) g.ids.push(String(t.id));
  }
  for (const t of ['tile_field', 'event'] as const) {
    for (const r of changes[t] ?? []) {
      const id = String(r.id);
      if (!store.isErased(id) && !(typeof r.tile_id === 'string' && store.isErased(r.tile_id))) continue;
      const g = group(String(r.tile_id));
      if (store.isErased(id)) g.ids.push(id);
      if (store.isErased(String(r.tile_id)) && !g.ids.includes(String(r.tile_id))) g.ids.push(String(r.tile_id));
      if (t === 'event') g.events++;
    }
  }
  return [...groups.values()]
    .filter((g) => g.ids.length > 0)
    .map((g) => ({
      ...g,
      // An event erased alone: its tile is not in the file, so name it from store device.
      name: g.name || store.sql.all<{ name: string }>('SELECT name FROM tile WHERE id = ?', [g.tile_id])[0]?.name || '',
    }));
}

/** Lifts the erasure of these ids: what a file brings can be added again. Propagates like any change. */
export function liftErasures(store: Store, ids: string[]): number {
  let n = 0;
  store.tx(() => {
    for (const id of ids) {
      if (!store.isErased(id)) continue;
      store.sql.run('UPDATE purge SET lifted = 1, updated_at = ?, device_id = ? WHERE id = ?', [
        store.hlc.now(),
        store.deviceId,
        id,
      ]);
      n++;
    }
  });
  return n;
}

/** Has this id been erased for good (and not lifted since)? */
export function isErased(store: Store, id: string): boolean {
  return store.sql.all('SELECT 1 FROM purge WHERE lifted = 0 AND id = ?', [id]).length > 0;
}
