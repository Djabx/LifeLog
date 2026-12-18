/** Reading exports (SQLite or JSON, every version) and checking each row before it is merged. */
import { coded } from '../errors';
import {
  ATTACHMENT_COLUMNS,
  COLUMNS,
  PURGE_SCHEMA,
  PURGE_TABLES,
  SCHEMA_VERSION,
  SYNC_TABLES,
  type SyncTable,
} from './schema';
import { TILE_SIZES } from '../domain/tile';
import { validDisplay } from '../domain/display';
import type { Sql } from './sql';
import { type JsonExport } from './common';
import type { ChangeSet, Row } from '../types';

/** Reads a SQLite export file opened in memory. */
export function readSqliteExport(src: Sql): ChangeSet {
  const tables = new Set(
    src.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name),
  );
  if (tables.has('tracker') && !tables.has('tile')) {
    // A file of version 1: say tile where it says tracker, in its own copy.
    for (const v of src.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'view'"))
      src.exec(`DROP VIEW "${v.name}"`);
    for (const q of [
      'ALTER TABLE tracker RENAME TO tile',
      'ALTER TABLE tile RENAME COLUMN tile TO size',
      'ALTER TABLE tracker_field RENAME TO tile_field',
      'ALTER TABLE tile_field RENAME COLUMN tracker_id TO tile_id',
      'ALTER TABLE event RENAME COLUMN tracker_id TO tile_id',
    ]) {
      try {
        src.exec(q);
      } catch {
        // A table or a column an old file lacks is simply not there to rename.
      }
    }
    return readSqliteExport(src);
  }
  if (!tables.has('tile') || !tables.has('event')) throw coded('err.not_lifelog');
  if (tables.has('meta')) {
    const [v] = src.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'");
    if (v && Number(v.value) > SCHEMA_VERSION) throw coded('err.newer_file');
  }
  const out = {} as ChangeSet;
  for (const t of SYNC_TABLES) {
    out[t] = tables.has(t) ? src.all<Row>(`SELECT * FROM ${t}`) : [];
  }
  // The settings. A file made before they were exported has a readable `source_look` (id, name, icon)
  // with no stamp to tell which side is newer: that is not data, leave it.
  for (const t of ['source_look', 'tag_order'] as const) {
    const stamped =
      tables.has(t) && src.all<{ name: string }>(`PRAGMA table_info(${t})`).some((c) => c.name === 'updated_at');
    out[t] = stamped ? src.all<Row>(`SELECT * FROM ${t}`) : [];
  }
  return out;
}

/**
 * A database made before counters were called tiles: rename its tables and columns in place, so
 * that nothing stored on this device is lost.
 */
export function upgradeLegacyTables(sql: Sql): void {
  const names = new Set(
    sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name),
  );
  if (!names.has('tracker') || names.has('tile')) return;
  for (const i of ['event_by_tracker_time', 'field_by_tracker']) sql.exec(`DROP INDEX IF EXISTS ${i}`);
  sql.exec('ALTER TABLE tracker RENAME TO tile');
  sql.exec('ALTER TABLE tile RENAME COLUMN tile TO size');
  sql.exec('ALTER TABLE tracker_field RENAME TO tile_field');
  sql.exec('ALTER TABLE tile_field RENAME COLUMN tracker_id TO tile_id');
  sql.exec('ALTER TABLE event RENAME COLUMN tracker_id TO tile_id');
  if (names.has('purge')) {
    // The kinds a purge row can name are checked by the table itself: rebuild it.
    sql.exec('ALTER TABLE purge RENAME TO purge_old');
    sql.exec(PURGE_SCHEMA);
    sql.exec(`INSERT INTO purge (id, tbl, updated_at, device_id) SELECT id, CASE tbl WHEN 'tracker' THEN 'tile' WHEN 'tracker_field' THEN 'tile_field' ELSE tbl END,
      updated_at, device_id FROM purge_old`);
    sql.exec('DROP TABLE purge_old');
  }
}

/** Reads a JSON export. */
export function readJsonExport(data: unknown): ChangeSet {
  const d = data as Partial<JsonExport>;
  if (!d || d.format !== 'lifelog') throw coded('err.not_lifelog');
  if ((d.schema_version ?? 0) > SCHEMA_VERSION) throw coded('err.newer_file');
  // Files of version 1 say tracker where we say tile, and keep the tile size under `tile`. Builds
  // made while the rename was under way wrote `tiles` but still said version 1: the keys decide.
  const legacy = d as { trackers?: Row[]; tracker_fields?: Row[] };
  const old = (d.schema_version ?? 0) < 2 && !d.tiles && !!legacy.trackers;
  const upgrade = (rows: Row[], size = false): Row[] =>
    !old
      ? rows
      : rows.map((r) => {
          const { tracker_id, tile, ...rest } = r as Row & { tracker_id?: unknown; tile?: unknown };
          const out: Row = { ...rest };
          if (tracker_id !== undefined) out.tile_id = tracker_id as string;
          if (size) out.size = (tile ?? null) as string | null;
          return out;
        });
  return {
    tile: upgrade((old ? legacy.trackers : d.tiles) ?? [], true),
    tile_field: upgrade((old ? legacy.tracker_fields : d.tile_fields) ?? []),
    event: upgrade(
      (d.events ?? []).map((e) => ({ ...e, measures: e.measures ? JSON.stringify(e.measures) : null })) as Row[],
    ),
    source_look: d.source_looks ?? [],
    tag_order: d.tag_orders ?? [],
  };
}

export function sanitizeAttachment(raw: Row): Row | null {
  if (!raw || typeof raw !== 'object') return null;
  const row: Row = {};
  for (const c of ATTACHMENT_COLUMNS) row[c] = raw[c] ?? null;
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
  if (!text(row.id) || !text(row.event_id) || !text(row.name) || !text(row.created_at) || !text(row.updated_at))
    return null;
  if (typeof row.kind !== 'string' || typeof row.mime !== 'string' || typeof row.device_id !== 'string') return null;
  if (
    typeof row.size !== 'number' ||
    !(row.size >= 0) ||
    typeof row.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(row.sha256)
  )
    return null;
  if (
    row.thumb !== null &&
    (typeof row.thumb !== 'string' || !row.thumb.startsWith('data:image/') || row.thumb.length > 40_000)
  )
    return null;
  return row;
}

export function sanitizePurge(raw: Row): Row | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, tbl, updated_at, device_id, lifted } = raw;
  if (typeof id !== 'string' || !id || typeof updated_at !== 'string' || !updated_at || typeof device_id !== 'string')
    return null;
  if (!PURGE_TABLES.includes(tbl as (typeof PURGE_TABLES)[number])) return null;
  return { id, tbl, updated_at, device_id, lifted: lifted === 1 ? 1 : 0 };
}

export function isTagList(s: string): boolean {
  try {
    return Array.isArray(JSON.parse(s));
  } catch {
    return false;
  }
}

/** Keeps only the known columns, checks the bare minimum. */
export function sanitize(table: SyncTable, raw: Row): Row | null {
  if (!raw || typeof raw !== 'object') return null;
  const row: Row = {};
  for (const c of COLUMNS[table]) {
    let v = raw[c];
    if (v === undefined) v = null;
    if (c === 'measures' && v !== null && typeof v === 'object') v = JSON.stringify(v);
    if (v !== null && typeof v !== 'string' && typeof v !== 'number') return null;
    row[c] = v;
  }
  if (typeof row.id !== 'string' || !row.id) return null;
  if (typeof row.updated_at !== 'string' || !row.updated_at) return null;
  if (typeof row.device_id !== 'string') return null;
  if (table === 'tile' && row.sort_order === null) row.sort_order = 0;
  if (table === 'tile' && row.achievements !== null && row.achievements !== 0 && row.achievements !== 1)
    row.achievements = null;
  if (table === 'tile' && row.size !== null && !(TILE_SIZES as readonly unknown[]).includes(row.size)) row.size = null;
  if (table === 'tile' && row.span !== null && row.span !== 0 && row.span !== 1) row.span = null;
  if (
    table === 'event' &&
    row.ended_at !== null &&
    (typeof row.ended_at !== 'string' || Number.isNaN(Date.parse(row.ended_at)))
  )
    row.ended_at = null;
  if (table === 'tile' && row.show_next !== null && row.show_next !== 0 && row.show_next !== 1) row.show_next = null;
  if (table === 'tile') row.display = validDisplay(row.display);
  if (table === 'tile' && row.grp !== null && (typeof row.grp !== 'string' || !row.grp.trim())) row.grp = null;
  if (table === 'tile' && row.tags !== null && (typeof row.tags !== 'string' || !isTagList(row.tags))) row.tags = null;
  if (table === 'tile' && row.pinned !== null && row.pinned !== 1) row.pinned = null;
  if (table === 'tile' && row.hide_log !== null && row.hide_log !== 1) row.hide_log = null;
  if (table === 'tile' && row.manual !== null && row.manual !== 0 && row.manual !== 1) row.manual = null;
  if (table === 'tile_field' && row.sort_order === null) row.sort_order = 0;
  if (table === 'event' && row.measures !== null) {
    try {
      const m = JSON.parse(String(row.measures));
      if (typeof m !== 'object' || Array.isArray(m)) return null;
    } catch {
      return null;
    }
  }
  return row;
}
