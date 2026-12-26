/** Helpers shared by the store and its parts (`store.ts`, `sync-merge.ts`, `trash.ts`…). */
import type { Store } from './store';
import type { LifeEvent, Row } from '../types';
import type { TileView } from '../domain/view';
import type { DayTotal } from '../domain/days';
import type { Sql } from './sql';

export const nowIso = () => new Date().toISOString();

export interface ConnectorStore {
  /** Reads what the app imports on its own (none when the server does it). */
  importItems?: (store: Store, ...args: never[]) => unknown;
  /** Keys of the meta table the connector rewrites when tiles are merged (restored by an undo). */
  mergeMeta?: string[];
  /** Called when `sources` were merged into `targetId`: `mapping` says, per source field, which target field it became. */
  onMerge?: (store: Store, targetId: string, mapping: Map<string, Record<string, string | null>>) => void;
}
export const connectorStores = import.meta.glob<ConnectorStore>('../../../../connectors/*/app/import.ts', {
  eager: true,
});
/** The import each connector brings, by connector id. */
export const IMPORTERS: Record<string, (store: Store, ...args: unknown[]) => unknown> = Object.fromEntries(
  Object.entries(connectorStores).flatMap(([path, m]) =>
    m.importItems ? [[path.split('/').slice(-3)[0], m.importItems as never]] : [],
  ),
);
export const MERGE_META = Object.values(connectorStores).flatMap((m) => m.mergeMeta ?? []);
export const ON_MERGE = Object.values(connectorStores).flatMap((m) => (m.onMerge ? [m.onMerge] : []));

/**
 * Old marker of permanently deleted tiles (rows emptied but kept).
 * Those rows are now erased for good at startup.
 */
export const LEGACY_PURGED_NAME = '∅';

/** Deleted event (trash), with the tile it belongs to. */
export type DeletedEvent = LifeEvent & { tile_name: string; tile_icon: string | null };

/** How long things stay in the trash before being deleted permanently and automatically. */
export const TRASH_DAYS = 30;

/** When something trashed at `deletedAt` is erased for good (ISO). */
export const purgeDate = (deletedAt: string) => new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();

/** Local time offset in minutes (e.g. +60 for Paris in winter). */
export const localOffset = (d: Date = new Date()) => -d.getTimezoneOffset();

/** Longest name and icon of a source look, in characters (the server checks the same limits). */
export const MAX_LOOK_NAME = 60;
export const MAX_LOOK_ICON = 16;
export const clip = (s: string, max: number) => [...s].slice(0, max).join('');

/** What a tile's screen reads (see `Store.tileDetail`). */
export interface TileDetail {
  view: TileView;
  stats: TileView;
  days: DayTotal[];
  origins: { group: string; source: string | null; n: number }[];
}

/** What the screens keep of each event in memory: the sync stamps stay in the database. */
export const LIST_COLUMNS = 'id, tile_id, occurred_at, tz_offset, measures, note, ended_at, source, created_at';

export function toEvent(r: Row): LifeEvent {
  // Edits the row in place: it is ours, and copying tens of thousands of them doubles the garbage.
  (r as Record<string, unknown>).measures = r.measures ? JSON.parse(String(r.measures)) : null;
  return r as unknown as LifeEvent;
}

/** The other sources that saw the same outing (see `dedupe`), as the JSON array in `event.source`. */
export const ALSO_SQL = "CASE WHEN json_valid(source) THEN json_extract(source, '$.also') END";

/** JSON export format. */
export interface JsonExport {
  format: 'lifelog';
  schema_version: number;
  exported_at: string;
  tiles: Row[];
  tile_fields: Row[];
  events: Array<Omit<Row, 'measures'> & { measures: Record<string, number> | null }>;
  /** Names and icons of sources of entries. Absent from files made before 0.46 and from partial exports' data. */
  source_looks?: Row[];
  /** The order of the tag chips. Same remark. */
  tag_orders?: Row[];
}

/** Two entries are the same when they start and end together. */
export const sameMoment = (e: Row) => `${e.occurred_at}|${e.ended_at ?? ''}`;

/** Writes the meta table of another database (an export being written). */
export class MetaWriter {
  constructor(private readonly sql: Sql) {}
  set(key: string, value: string) {
    this.sql.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
      key,
      value,
    ]);
  }
}
