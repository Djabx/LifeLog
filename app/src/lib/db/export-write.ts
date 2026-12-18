/** Writing exports: the JSON one and the SQLite file, with its readable layer (`exports/derived.sql`). */
import {
  COLUMNS,
  DATA_SCHEMA,
  SCHEMA_VERSION,
  SETTINGS_SCHEMA,
  SOURCE_LOOK_COLUMNS,
  DATA_TABLES,
  TAG_ORDER_COLUMNS,
} from './schema';
import type { Sql } from './sql';
import { nowIso, MetaWriter, type JsonExport } from './common';
import EXPORT_DERIVED from '../../../../exports/derived.sql?raw';
import type { ChangeSet, Row } from '../types';
import { APP_VERSION, type Store } from './store';

/** All syncable rows (including deleted ones, to propagate the deletions). */
export function snapshot(store: Store, only?: string[]): ChangeSet {
  const { tile, tile_field, event, source_look, tag_order } = store.changesSince('');
  // What an export carries: the data and the settings, not the erasure markers or the attachment rows.
  const all: ChangeSet = { tile, tile_field, event, source_look, tag_order };
  if (!only) return all;
  // A partial export carries nothing that was deleted, not even the markers that propagate deletions.
  const keep = new Set(only);
  const live = <T extends Row>(rows: T[], key: string) =>
    rows.filter((r) => r.deleted_at == null && keep.has(String(r[key])));
  // The settings (source names, tag order) belong to the whole account, not to some tiles.
  return {
    ...all,
    source_look: [],
    tag_order: [],
    tile: live(all.tile, 'id'),
    tile_field: live(all.tile_field, 'tile_id'),
    event: live(all.event, 'tile_id'),
  };
}

export function exportJson(store: Store, only?: string[]): JsonExport {
  const s = store.snapshot(only);
  return {
    format: 'lifelog',
    schema_version: SCHEMA_VERSION,
    exported_at: nowIso(),
    tiles: s.tile,
    tile_fields: s.tile_field,
    events: s.event.map((e) => ({ ...e, measures: e.measures ? JSON.parse(String(e.measures)) : null })),
    source_looks: s.source_look ?? [],
    tag_orders: s.tag_order ?? [],
  };
}

/** Fills an empty database (export file) with the data, or only with the given tiles' (live rows). */
export function writeExport(store: Store, target: Sql, only?: string[]): void {
  target.exec(DATA_SCHEMA);
  target.exec(SETTINGS_SCHEMA);
  const meta = new MetaWriter(target);
  meta.set('schema_version', String(SCHEMA_VERSION));
  meta.set('app_version', APP_VERSION);
  meta.set('exported_at', nowIso());
  meta.set('device_id', store.deviceId);
  meta.set('created_at', store.getMeta('created_at') ?? nowIso());
  const s = store.snapshot(only);
  target.exec('BEGIN');
  for (const t of DATA_TABLES) {
    const cols = COLUMNS[t];
    for (const row of s[t]) {
      target.run(
        `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        cols.map((c) => row[c] ?? null),
      );
    }
  }
  for (const [t, cols] of [
    ['source_look', SOURCE_LOOK_COLUMNS],
    ['tag_order', TAG_ORDER_COLUMNS],
  ] as const) {
    for (const row of s[t] ?? []) {
      target.run(
        `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        cols.map((c) => row[c] ?? null),
      );
    }
  }
  target.exec('COMMIT');
  store.writeReadable(target, only);
}

/**
 * The readable layer (tags, one row per measure, attachments, a view): built by the
 * SQL file the server runs too, from the rows just written. Only live rows, whatever `only` says.
 */
export function writeReadable(store: Store, target: Sql, only?: string[]): void {
  target.exec(EXPORT_DERIVED);
  const files = store.sql.all<Row>(
    `SELECT id, event_id, kind, name, mime, size, sha256, created_at FROM attachment ORDER BY created_at, id`,
  );
  // What counts as live is decided once, by the view of the shared SQL file.
  const liveEvents = new Set(target.all<{ id: string }>('SELECT id FROM v_event').map((r) => r.id));
  target.exec('BEGIN');
  for (const f of files) {
    if (!liveEvents.has(String(f.event_id))) continue;
    target.run('INSERT INTO attachment VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      f.id,
      f.event_id,
      f.kind,
      f.name,
      f.mime,
      f.size,
      f.sha256,
      f.created_at,
    ]);
  }
  target.exec('COMMIT');
}
