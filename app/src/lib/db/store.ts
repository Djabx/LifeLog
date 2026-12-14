import type { DemoTile } from '../demo';
import {
  ADDED_COLUMNS,
  ATTACHMENT_ADDED,
  ATTACHMENT_COLUMNS,
  COLUMNS,
  DATA_SCHEMA,
  LOCAL_SCHEMA,
  PURGE_COLUMNS,
  PURGE_SCHEMA,
  PURGE_TABLES,
  SCHEMA_VERSION,
  SOURCE_LOOK_COLUMNS,
  SYNC_TABLES,
  type SyncTable,
} from './schema';
import { TILE_SIZES } from '../domain/tile';
import { buildView, summaryOf, type TileView } from '../domain/view';
import { dayTotals, type DayTotal } from '../domain/days';
import { evDay } from '../domain/stats';
import { isSpan } from '../domain/span';
import { originGroup } from '../origin-group';
import { displayFlags, validDisplay } from '../domain/display';
import { unitFactor } from '../domain/units';
import { MAX_TAG_LENGTH, normalizeTags, tagColumns, tagsOf } from '../domain/tags';
import type { MergePreviewSource, MergeResult, MergeSource } from '../domain/merge';
import { Hlc } from './hlc';
import { newDeviceId, uuidv7 } from './ids';
import type { Sql } from './sql';
import EXPORT_DERIVED from './export-derived.sql?raw';
import { MANIFESTS, sourceKindSql } from '../connectors/manifest';
import { readTraceSource, type TraceItem } from '../io/trace-import';
import type {
  ChangeSet,
  EventInput,
  FieldInput,
  LifeEvent,
  MergeSummary,
  ErasedGroup,
  Row,
  Tile,
  TileField,
  TileInput,
} from '../types';

export const APP_VERSION = '0.37.1'; // x-release-please-version

/** JSON export format. */
export interface JsonExport {
  format: 'lifelog';
  schema_version: number;
  exported_at: string;
  tiles: Row[];
  tile_fields: Row[];
  events: Array<Omit<Row, 'measures'> & { measures: Record<string, number> | null }>;
}

const nowIso = () => new Date().toISOString();

interface ConnectorStore {
  importItems: (store: Store, ...args: never[]) => unknown;
  /** Keys of the meta table the connector rewrites when tiles are merged (restored by an undo). */
  mergeMeta?: string[];
  /** Called when `sources` were merged into `targetId`: `mapping` says, per source field, which target field it became. */
  onMerge?: (store: Store, targetId: string, mapping: Map<string, Record<string, string | null>>) => void;
}
const connectorStores = import.meta.glob<ConnectorStore>('../../../../connectors/*/app/import.ts', { eager: true });
/** The import each connector brings, by connector id. */
const IMPORTERS: Record<string, (store: Store, ...args: unknown[]) => unknown> = Object.fromEntries(
  Object.entries(connectorStores).map(([path, m]) => [path.split('/').slice(-3)[0], m.importItems as never]),
);
const MERGE_META = Object.values(connectorStores).flatMap((m) => m.mergeMeta ?? []);
const ON_MERGE = Object.values(connectorStores).flatMap((m) => (m.onMerge ? [m.onMerge] : []));

/**
 * Old marker of permanently deleted tiles (rows emptied but kept).
 * Those rows are now erased for good at startup.
 */
const LEGACY_PURGED_NAME = '∅';

/** Deleted event (trash), with the tile it belongs to. */
export type DeletedEvent = LifeEvent & { tile_name: string; tile_icon: string | null };

/** How long things stay in the trash before being deleted permanently and automatically. */
export const TRASH_DAYS = 30;

/** When something trashed at `deletedAt` is erased for good (ISO). */
export const purgeDate = (deletedAt: string) => new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();

/** Local time offset in minutes (e.g. +60 for Paris in winter). */
export const localOffset = (d: Date = new Date()) => -d.getTimezoneOffset();

/** Longest name and icon of a source look, in characters (the server checks the same limits). */
const MAX_LOOK_NAME = 60;
const MAX_LOOK_ICON = 16;
const clip = (s: string, max: number) => [...s].slice(0, max).join('');

/** What a tile's screen reads (see `Store.tileDetail`). */
export interface TileDetail {
  view: TileView;
  stats: TileView;
  days: DayTotal[];
  origins: { group: string; source: string | null; n: number }[];
}

/** What the screens keep of each event in memory: the sync stamps stay in the database. */
const LIST_COLUMNS = 'id, tile_id, occurred_at, tz_offset, measures, note, ended_at, source, created_at';

function toEvent(r: Row): LifeEvent {
  // Edits the row in place: it is ours, and copying tens of thousands of them doubles the garbage.
  (r as Record<string, unknown>).measures = r.measures ? JSON.parse(String(r.measures)) : null;
  return r as unknown as LifeEvent;
}

/** The other sources that saw the same outing (see `dedupe`), as the JSON array in `event.source`. */
const ALSO_SQL = "CASE WHEN json_valid(source) THEN json_extract(source, '$.also') END";

/**
 * Access to LifeLog data. All writes go through here,
 * get an HLC timestamp, and are mergeable (last-writer-wins per row).
 */
export class Store {
  readonly deviceId: string;
  readonly hlc: Hlc;

  constructor(readonly sql: Sql) {
    upgradeLegacyTables(sql);
    sql.exec(DATA_SCHEMA);
    sql.exec(LOCAL_SCHEMA);
    sql.exec(PURGE_SCHEMA);
    const attCols = sql.all<{ name: string }>('PRAGMA table_info(attachment)').map((c) => c.name);
    for (const { column, type } of ATTACHMENT_ADDED)
      if (!attCols.includes(column)) sql.exec(`ALTER TABLE attachment ADD COLUMN ${column} ${type}`);
    // A purge table made before attachments existed does not accept them: rebuild it.
    const [purgeDef] = sql.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'purge'",
    );
    if (purgeDef && !purgeDef.sql.includes("'attachment'")) {
      sql.exec(`ALTER TABLE purge RENAME TO purge_old`);
      sql.exec(PURGE_SCHEMA);
      sql.exec(
        `INSERT INTO purge (id, tbl, updated_at, device_id) SELECT id, tbl, updated_at, device_id FROM purge_old`,
      );
      sql.exec(`DROP TABLE purge_old`);
    }
    const purgeCols = sql.all<{ name: string }>('PRAGMA table_info(purge)').map((c) => c.name);
    if (!purgeCols.includes('lifted')) sql.exec('ALTER TABLE purge ADD COLUMN lifted INTEGER NOT NULL DEFAULT 0');
    const added: string[] = [];
    for (const { table, column, type } of ADDED_COLUMNS) {
      const cols = sql.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
      if (!cols.includes(column)) {
        sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        added.push(`${table}.${column}`);
      }
    }
    // Rows pulled or edited before these columns existed hold nothing in them: the next sync
    // fetches the server's values before pushing anything (ADR 0001).
    if (added.length) this.setRefill([...new Set([...this.refill(), ...added])]);
    this.ensureSourceKind();
    let deviceId = this.getMeta('device_id');
    if (!deviceId) {
      deviceId = newDeviceId();
      this.setMeta('device_id', deviceId);
      this.setMeta('created_at', nowIso());
    }
    this.setMeta('schema_version', String(SCHEMA_VERSION));
    this.setMeta('app_version', APP_VERSION);
    this.deviceId = deviceId;
    this.hlc = new Hlc(deviceId);
    for (const t of [...SYNC_TABLES, 'purge', 'attachment', 'source_look']) {
      const [row] = sql.all<{ m: string | null }>(`SELECT max(updated_at) AS m FROM ${t}`);
      if (row?.m) this.hlc.receive(row.m);
    }
    // Files attached before they could sync get their stamp now, so the next sync sends them.
    for (const { id } of sql.all<{ id: string }>("SELECT id FROM attachment WHERE updated_at = ''")) {
      sql.run('UPDATE attachment SET updated_at = ?, device_id = ? WHERE id = ?', [this.hlc.now(), deviceId, id]);
    }
  }

  /**
   * `event.source_kind` (which connector an entry comes from) and `event.source_also` (the other
   * sources that saw the same outing) are computed by SQLite from `source`, and indexed: what the
   * imports brought, the tags and the origins are then read without scanning every entry. Local
   * only (never synced nor exported). Rebuilt when the connectors' rules change.
   */
  private ensureSourceKind(): void {
    const expr = `${sourceKindSql('source')}|${ALSO_SQL}`;
    const cols = this.sql.all<{ name: string }>('PRAGMA table_xinfo(event)').map((c) => c.name);
    if (cols.includes('source_kind') && this.getMeta('source_kind_rules') === expr) return;
    // Rebuilding the index of a big database takes a moment, once per change of the rules.
    this.sql.exec('DROP INDEX IF EXISTS event_by_source_kind');
    this.sql.exec('DROP INDEX IF EXISTS event_by_source_also');
    for (const c of ['source_kind', 'source_also'])
      if (cols.includes(c)) this.sql.exec(`ALTER TABLE event DROP COLUMN ${c}`);
    this.sql.exec(
      `ALTER TABLE event ADD COLUMN source_kind TEXT GENERATED ALWAYS AS (${sourceKindSql('source')}) VIRTUAL`,
    );
    this.sql.exec(`ALTER TABLE event ADD COLUMN source_also TEXT GENERATED ALWAYS AS (${ALSO_SQL}) VIRTUAL`);
    this.sql.exec('CREATE INDEX event_by_source_kind ON event(source_kind) WHERE source_kind IS NOT NULL');
    this.sql.exec('CREATE INDEX event_by_source_also ON event(source_also) WHERE source_also IS NOT NULL');
    this.setMeta('source_kind_rules', expr);
  }

  // ---------- meta ----------

  getMeta(key: string): string | null {
    const [row] = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]);
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.sql.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
      key,
      value,
    ]);
  }

  // ---------- tiles ----------

  listTiles(opts: { includeArchived?: boolean } = {}): Tile[] {
    const where = opts.includeArchived ? 'deleted_at IS NULL' : 'deleted_at IS NULL AND archived_at IS NULL';
    return this.sql.all<Tile>(`SELECT * FROM tile WHERE ${where} ORDER BY sort_order, created_at`);
  }

  getTile(id: string): Tile | null {
    const [t] = this.sql.all<Tile>('SELECT * FROM tile WHERE id = ? AND deleted_at IS NULL', [id]);
    return t ?? null;
  }

  /** The tile, or a throw when it is missing or in the trash. (also used by the connectors' importers). */
  liveTile(id: string): Tile {
    const t = this.getTile(id);
    if (!t) throw new Error('Tuile introuvable');
    return t;
  }

  /** `row` with `patch` applied and stamped as changed now by this device. (also used by the connectors' importers). */
  stamp<T extends object>(row: T, patch: Record<string, unknown> = {}): Row {
    return { ...row, ...patch, updated_at: this.hlc.now(), device_id: this.deviceId } as unknown as Row;
  }

  listFields(tileId?: string): TileField[] {
    return tileId
      ? this.sql.all<TileField>(
          'SELECT * FROM tile_field WHERE tile_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at',
          [tileId],
        )
      : this.sql.all<TileField>('SELECT * FROM tile_field WHERE deleted_at IS NULL ORDER BY sort_order, created_at');
  }

  /**
   * The tags a saved tile ends up with: `tagList` when given; else `grp` (a single tag, as the importers
   * pass it) unless the tile already starts with it, in which case its tags are kept; else unchanged.
   */
  private tagsFromInput(input: TileInput, existing: Tile | null): string[] {
    const current = existing ? tagsOf(existing) : [];
    if (input.tagList !== undefined) return input.tagList ?? [];
    if (input.grp === undefined) return current;
    const grp = input.grp?.trim() || null;
    return grp === (current[0] ?? null) ? current : grp ? [grp] : [];
  }

  /** Creates or modifies a tile and its measure fields. */
  saveTile(input: TileInput, fields: FieldInput[] = []): Tile {
    const stamp = this.hlc.now();
    const existing = input.id ? this.getTile(input.id) : null;
    const id = existing?.id ?? input.id ?? uuidv7();
    const goal = input.goal_kind && input.goal_count && input.goal_period;
    const t: Tile = {
      id,
      name: input.name.trim(),
      icon: input.icon || null,
      color: input.color || null,
      polarity: input.polarity,
      display_mode: input.display_mode,
      goal_kind: goal ? input.goal_kind : null,
      goal_count: goal ? Math.max(0, Math.round(Number(input.goal_count))) : null,
      goal_period: goal ? input.goal_period : null,
      sort_order: existing?.sort_order ?? this.nextSortOrder(),
      archived_at: existing?.archived_at ?? null,
      achievements: input.achievements === undefined ? (existing?.achievements ?? null) : input.achievements,
      size: input.size === undefined ? (existing?.size ?? null) : input.size,
      show_next: input.show_next === undefined ? (existing?.show_next ?? null) : input.show_next ? 1 : null,
      span: input.span === undefined ? (existing?.span ?? null) : input.span ? 1 : null,
      display: input.display === undefined ? (existing?.display ?? null) : validDisplay(input.display),
      manual: input.manual === undefined ? (existing?.manual ?? null) : input.manual === 0 ? 0 : null,
      pinned: input.pinned === undefined ? (existing?.pinned ?? null) : input.pinned ? 1 : null,
      hide_log: input.hide_log === undefined ? (existing?.hide_log ?? null) : input.hide_log ? 1 : null,
      ...tagColumns(this.tagsFromInput(input, existing)),
      created_at: existing?.created_at ?? nowIso(),
      updated_at: stamp,
      deleted_at: null,
      device_id: this.deviceId,
    };
    if (!t.name) throw new Error('Nom obligatoire');
    this.tx(() => {
      this.upsert('tile', t as unknown as Row);
      const current = this.listFields(id);
      const keep = new Set<string>();
      fields.forEach((f, i) => {
        if (!f.name.trim()) return;
        const prev = f.id ? current.find((c) => c.id === f.id) : undefined;
        const row: TileField = {
          id: prev?.id ?? f.id ?? uuidv7(),
          tile_id: id,
          name: f.name.trim(),
          unit: f.unit?.trim() || null,
          sort_order: i,
          created_at: prev?.created_at ?? nowIso(),
          updated_at: this.hlc.now(),
          deleted_at: null,
          device_id: this.deviceId,
        };
        keep.add(row.id);
        if (!prev || prev.name !== row.name || prev.unit !== row.unit || prev.sort_order !== row.sort_order) {
          this.upsert('tile_field', row as unknown as Row);
        }
      });
      for (const c of current) {
        if (!keep.has(c.id)) {
          this.upsert('tile_field', this.stamp(c, { deleted_at: nowIso() }));
        }
      }
    });
    return t;
  }

  setArchived(id: string, archived: boolean): void {
    const t = this.getTile(id);
    if (!t) return;
    this.upsert('tile', this.stamp(t, { archived_at: archived ? nowIso() : null }));
  }

  /** Archives or unarchives several tiles in one transaction. */
  setArchivedMany(ids: string[], archived: boolean): void {
    this.tx(() => {
      for (const id of ids) this.setArchived(id, archived);
    });
  }

  /** Moves several tiles to the trash in one transaction (one commit instead of one per entry). */
  deleteTiles(ids: string[]): void {
    this.tx(() => {
      for (const id of ids) this.deleteTile(id);
    });
  }

  /** Brings several tiles back from the trash in one transaction. */
  restoreTiles(ids: string[]): void {
    this.tx(() => {
      for (const id of ids) this.restoreTile(id);
    });
  }

  /** Pins or unpins several tiles at once. Returns the ids that changed, to undo it. */
  setPinned(ids: string[], pinned: boolean): string[] {
    const changed: string[] = [];
    this.tx(() => {
      for (const id of ids) {
        const t = this.getTile(id);
        if (!t || (t.pinned === 1) === pinned) continue;
        changed.push(id);
        this.upsert('tile', this.stamp(t, { pinned: pinned ? 1 : null }));
      }
    });
    return changed;
  }

  /** Changes what the tile shows big (null: automatic), from the tile itself. */
  setDisplay(id: string, display: string | null): void {
    const t = this.getTile(id);
    if (!t) return;
    const d = validDisplay(display);
    this.upsert('tile', this.stamp(t, { ...displayFlags(d, t.display_mode), display: d }));
  }

  /** Adds and removes tags on several tiles at once. Returns what each changed tile had before, to undo it. */
  setTags(ids: string[], change: { add?: string[]; remove?: string[] }): { id: string; tags: string[] }[] {
    const add = normalizeTags(change.add ?? []);
    const drop = new Set((change.remove ?? []).map((r) => r.trim().toLowerCase()));
    const before: { id: string; tags: string[] }[] = [];
    this.tx(() => {
      for (const id of ids) {
        const t = this.getTile(id);
        if (!t) continue;
        const old = tagsOf(t);
        const next = normalizeTags([...old.filter((x) => !drop.has(x.toLowerCase())), ...add]);
        if (next.join('\u0000') === old.join('\u0000')) continue;
        before.push({ id, tags: old });
        this.upsert('tile', this.stamp(t, tagColumns(next)));
      }
    });
    return before;
  }

  /** Puts back the tags returned by `setTags` (undo). */
  restoreTags(before: { id: string; tags: string[] }[]): void {
    this.tx(() => {
      for (const b of before) {
        const t = this.getTile(b.id);
        if (t) this.upsert('tile', this.stamp(t, tagColumns(b.tags)));
      }
    });
  }

  /** Renames a tag on every tile that has it (renaming onto an existing tag merges them). Returns the tiles changed. */
  renameTag(from: string, to: string): number {
    const target = to.trim().slice(0, MAX_TAG_LENGTH);
    if (!target) return 0;
    return this.rewriteTag(from, (tags) =>
      normalizeTags(tags.map((x) => (x.toLowerCase() === from.trim().toLowerCase() ? target : x))),
    );
  }

  /** Removes a tag from every tile that has it (the tiles themselves stay). Returns the tiles changed. */
  deleteTag(name: string): number {
    return this.rewriteTag(name, (tags) => tags.filter((x) => x.toLowerCase() !== name.trim().toLowerCase()));
  }

  private rewriteTag(name: string, fn: (tags: string[]) => string[]): number {
    const key = name.trim().toLowerCase();
    let n = 0;
    this.tx(() => {
      for (const t of this.listTiles({ includeArchived: true })) {
        const tags = tagsOf(t);
        if (!tags.some((x) => x.toLowerCase() === key)) continue;
        this.upsert('tile', this.stamp(t, tagColumns(fn(tags))));
        n++;
      }
    });
    return n;
  }

  /**
   * One tag per data source: every tile holding entries from a source gets that source's tag,
   * next to the ones it has, so a tile fed by Strava and Apple Health carries both. `tags` maps
   * a source to the tag's text. Returns the number of tiles that gained a tag.
   */
  tagSources(tags: Partial<Record<'health' | 'strava' | 'lichess' | 'steam', string>>): number {
    const gains = new Map<string, string[]>();
    for (const [source, tag] of Object.entries(tags)) {
      if (!tag) continue;
      const rows = this.sql.all<{ tile_id: string }>(
        `SELECT DISTINCT e.tile_id FROM event e JOIN tile t ON t.id = e.tile_id
         WHERE e.deleted_at IS NULL AND t.deleted_at IS NULL AND (e.source_kind = ? OR e.source_also LIKE ?)`,
        [source, `%"${source}"%`],
      );
      for (const { tile_id: id } of rows) {
        const t = this.getTile(id);
        if (t && !tagsOf(t).some((x) => x.toLowerCase() === tag.toLowerCase()))
          gains.set(id, [...(gains.get(id) ?? []), tag]);
      }
    }
    this.tx(() => {
      for (const [id, add] of gains) this.setTags([id], { add });
    });
    return gains.size;
  }

  /** Whether entries are also typed by hand (the +1 button), next to external data. */
  setManual(id: string, manual: boolean): void {
    const t = this.getTile(id);
    if (!t || (t.manual !== 0) === manual) return;
    this.upsert('tile', this.stamp(t, { manual: manual ? null : 0 }));
  }

  /** Soft deletion of the tile and its events. */
  deleteTile(id: string): void {
    const t = this.getTile(id);
    if (!t) return;
    const at = nowIso();
    this.tx(() => {
      this.upsert('tile', this.stamp(t, { deleted_at: at }));
      for (const f of this.listFields(id)) {
        this.upsert('tile_field', this.stamp(f, { deleted_at: at }));
      }
      for (const e of this.sql.all<Row>('SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL', [id])) {
        this.upsert('event', this.stamp(e, { deleted_at: at }));
      }
    });
  }

  reorderTiles(ids: string[]): void {
    this.tx(() => {
      ids.forEach((id, i) => {
        const t = this.getTile(id);
        if (t && t.sort_order !== i) {
          this.upsert('tile', this.stamp(t, { sort_order: i }));
        }
      });
    });
  }

  private nextSortOrder(): number {
    const [r] = this.sql.all<{ m: number | null }>('SELECT max(sort_order) AS m FROM tile WHERE deleted_at IS NULL');
    return (r?.m ?? -1) + 1;
  }

  // ---------- events ----------

  /** Non-deleted events of a tile, newest first. */
  listEvents(tileId: string, opts: { limit?: number } = {}): LifeEvent[] {
    const rows = this.sql.all<Row>(
      `SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC${opts.limit ? ' LIMIT ' + Math.floor(opts.limit) : ''}`,
      [tileId],
    );
    return this.fold(rows.map(toEvent));
  }

  /**
   * Entries that are the same fact as another one (`event.same_as`), as they read: the secondary
   * entries (live, in the tile of a live primary) are left out and their measures complete the
   * primary one. The primary wins; a secondary only fills what it lacks, oldest secondary first. Only direct, flat links
   * count: if two devices link in opposite ways (a cycle or a chain), every entry of it stays visible.
   */
  private folding(ids?: string[]): { hidden: Set<string>; extra: Map<string, Record<string, number>[]> } {
    const hidden = new Set<string>();
    const extra = new Map<string, Record<string, number>[]>();
    // Only the links that touch the entries in hand, when they are known: the cost follows them,
    // not every linked entry of the database.
    const only = ids
      ? 'AND (s.id IN (SELECT value FROM json_each(?1)) OR s.same_as IN (SELECT value FROM json_each(?1)))'
      : '';
    const rows = this.sql.all<Row>(
      `SELECT s.id, s.same_as AS root, s.measures FROM event s
       JOIN event r ON r.id = s.same_as AND r.deleted_at IS NULL AND r.same_as IS NULL AND r.tile_id = s.tile_id
       WHERE s.same_as IS NOT NULL AND s.deleted_at IS NULL ${only} ORDER BY s.occurred_at`,
      ids ? [JSON.stringify(ids)] : [],
    );
    for (const r of rows) {
      hidden.add(String(r.id));
      const list = extra.get(String(r.root)) ?? [];
      if (r.measures) list.push(JSON.parse(String(r.measures)));
      extra.set(String(r.root), list);
    }
    return { hidden, extra };
  }

  /** Folds the entries in hand; `all` when they are every entry (no need to name them). */
  private fold(events: LifeEvent[], all = false): LifeEvent[] {
    if (!events.length) return events;
    const { hidden, extra } = this.folding(all ? undefined : events.map((e) => e.id));
    if (!hidden.size) return events;
    const out: LifeEvent[] = [];
    for (const e of events) {
      if (hidden.has(e.id)) continue;
      const more = extra.get(e.id);
      if (more?.length) {
        const merged: Record<string, number> = {};
        for (const m of [e.measures ?? {}, ...more])
          for (const [k, v] of Object.entries(m)) if (!(k in merged)) merged[k] = v;
        e.measures = merged;
      }
      out.push(e);
    }
    return out;
  }

  /** All non-deleted events (for the dashboard), oldest first. */
  listAllEvents(only?: string[]): LifeEvent[] {
    const keep = only && new Set(only);
    return this.fold(
      this.sql
        .all<Row>(`SELECT ${LIST_COLUMNS} FROM event WHERE deleted_at IS NULL ORDER BY occurred_at`)
        .map(toEvent)
        .filter((e) => !keep || keep.has(e.tile_id)),
      true,
    );
  }

  /**
   * Every non-deleted event of a tile, in no particular order, with only what a tile reads:
   * no origin, and a note only on the entries a tile can show (planned, or a period still running).
   */
  private tileEventsOf(tileId: string, nowIso: string, withSource = false): LifeEvent[] {
    const rows = this.sql
      .all<Row>(
        `SELECT id, tile_id, occurred_at, tz_offset, measures, ended_at, created_at,${withSource ? ' source,' : ''}
                CASE WHEN occurred_at > ? OR ended_at IS NULL THEN note END AS note
         FROM event WHERE tile_id = ? AND deleted_at IS NULL`,
        [nowIso, tileId],
      )
      .map(toEvent);
    return this.fold(rows);
  }

  /**
   * The home screen's tiles: one summary per tile, computed here from its entries, one tile
   * at a time, so the page never has to hold the entries themselves (see `summaryOf`).
   */
  summaries(now: number): TileView[] {
    const fields = new Map<string, TileField[]>();
    for (const f of this.listFields()) {
      const list = fields.get(f.tile_id);
      if (list) list.push(f);
      else fields.set(f.tile_id, [f]);
    }
    const tz = localOffset(new Date(now));
    const nowIso = new Date(now).toISOString();
    return this.listTiles().map((tr) =>
      summaryOf(buildView(tr, fields.get(tr.id) ?? [], this.tileEventsOf(tr.id, nowIso), now, tz)),
    );
  }

  /**
   * What a tile's screen shows, computed here so that the page never holds the tile's entries
   * (ADR 0002): the view without its entries (`view`), the same with the origins in `hide`
   * switched off (`stats`) and its day totals (`days`), and the origins with how many entries each.
   */
  tileDetail(tileId: string, now: number, hide: readonly string[] = []): TileDetail | null {
    const tile = this.getTile(tileId);
    if (!tile) return null;
    const fields = this.listFields(tileId);
    const tz = localOffset(new Date(now));
    const all = this.tileEventsOf(tileId, new Date(now).toISOString(), true);
    const origins = new Map<string, { group: string; source: string | null; n: number }>();
    for (const e of all) {
      const group = originGroup(e.source);
      const o = origins.get(group);
      if (o) o.n++;
      else origins.set(group, { group, source: e.source ?? null, n: 1 });
    }
    const view = buildView(tile, fields, all, now, tz);
    const shown = hide.length
      ? buildView(tile, fields, all, now, tz, (e) => !hide.includes(originGroup(e.source)))
      : view;
    return {
      view: summaryOf(view),
      stats: summaryOf(shown),
      days: dayTotals(shown.events),
      origins: [...origins.values()],
    };
  }

  /**
   * A tile's past entries (no planned ones, no period still running), newest first, `limit` at
   * most: the journal reads them a page at a time.
   */
  pastEvents(tileId: string, now: number, limit: number): LifeEvent[] {
    const nowIso = new Date(now).toISOString();
    const tile = this.getTile(tileId);
    const spans = !!tile && isSpan(tile);
    const rows = this.sql.all<Row>(
      `SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL AND occurred_at <= ?
       ${spans ? 'AND ended_at IS NOT NULL AND ended_at <= ?' : ''}
       -- An entry folded into another one (see folding) is not a row of the journal: leave it
       -- out before the limit, or a page would come out short.
       AND NOT EXISTS (SELECT 1 FROM event r WHERE r.id = event.same_as AND r.deleted_at IS NULL
                       AND r.same_as IS NULL AND r.tile_id = event.tile_id)
       ORDER BY occurred_at DESC LIMIT ?`,
      spans ? [tileId, nowIso, nowIso, Math.floor(limit)] : [tileId, nowIso, Math.floor(limit)],
    );
    return this.fold(rows.map(toEvent));
  }

  /** A tile's entries counted on a local day (`evDay`), past and planned, with the origins in `hide` left out. */
  dayEvents(tileId: string, day: string, hide: readonly string[] = []): LifeEvent[] {
    // The day of an entry depends on its time zone and, for a period, on its end: read a margin
    // around the day, then keep the entries that fall on it.
    const from = new Date(Date.parse(day + 'T00:00:00Z') - 2 * 86_400_000).toISOString();
    const to = new Date(Date.parse(day + 'T00:00:00Z') + 3 * 86_400_000).toISOString();
    const rows = this.sql.all<Row>(
      `SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL
       AND ((occurred_at >= ? AND occurred_at < ?) OR (ended_at >= ? AND ended_at < ?))
       ORDER BY occurred_at`,
      [tileId, from, to, from, to],
    );
    return this.fold(rows.map(toEvent)).filter((e) => evDay(e) === day && !hide.includes(originGroup(e.source)));
  }

  /**
   * The view of a tile being edited, without its entries: the saved entries of `tileId` read
   * with the draft settings (the form previews its display choices).
   */
  previewView(draft: Tile, fields: TileField[], tileId: string | null, now: number): TileView {
    const events = tileId ? this.tileEventsOf(tileId, new Date(now).toISOString()) : [];
    return summaryOf(buildView(draft, fields, events, now, localOffset(new Date(now))));
  }

  /** What each source brought to a tile: entries and the last arrival, by connector id. */
  broughtIn(tileId: string): Record<string, { n: number; last: string }> {
    const out: Record<string, { n: number; last: string }> = {};
    for (const kind of Object.keys(MANIFESTS)) {
      const [r] = this.sql.all<{ n: number; last: string | null }>(
        `SELECT COUNT(*) AS n, MAX(created_at) AS last FROM event
         WHERE tile_id = ? AND deleted_at IS NULL AND (source_kind = ? OR source_also LIKE ?)`,
        [tileId, kind, `%"${kind}"%`],
      );
      if (r?.n) out[kind] = { n: r.n, last: r.last ?? '' };
    }
    return out;
  }

  /**
   * One entry per tile and origin (calendar, forge account, Apple Health type): enough to
   * name where a tile's entries come from without reading them all.
   */
  originSamples(): { tile_id: string; source: string }[] {
    return this.sql.all<{ tile_id: string; source: string }>(
      `SELECT tile_id, source FROM event WHERE deleted_at IS NULL AND source IS NOT NULL
       GROUP BY tile_id, CASE WHEN json_valid(source)
         THEN COALESCE(json_extract(source, '$.forge'), json_extract(source, '$.feed'), json_extract(source, '$.cal'), json_extract(source, '$.health'), '')
         ELSE '' END`,
    );
  }

  /**
   * What the file imports brought (Apple Health, Strava export, GPX/TCX/FIT files): the number of
   * entries and the last time one was added, per kind. Computed in SQL, without reading the entries.
   */
  importSummary(): { kind: string; count: number; last: string | null; tiles: string[] }[] {
    // The sources that only exist as file imports; entries of one outing seen by two of them count for both.
    const kinds = Object.values(MANIFESTS)
      .filter((m) => m.kinds.length === 1 && m.kinds[0] === 'import')
      .map((m) => m.id)
      .sort();
    const rows: { kind: string; count: number; last: string | null; tiles: string[] }[] = [];
    for (const kind of kinds) {
      const where = `deleted_at IS NULL AND (source_kind = ? OR source_also LIKE ?)`;
      const args = [kind, `%"${kind}"%`];
      const [r] = this.sql.all<{ count: number; last: string | null }>(
        `SELECT COUNT(*) AS count, MAX(created_at) AS last FROM event WHERE ${where}`,
        args,
      );
      if (!r.count) continue;
      const tiles = this.sql
        .all<{ tile_id: string }>(`SELECT DISTINCT tile_id FROM event WHERE ${where}`, args)
        .map((x) => x.tile_id);
      rows.push({ kind, count: r.count, last: r.last, tiles });
    }
    return rows;
  }

  /**
   * The next `limit` events (non-deleted, in insertion order) after `cursor`, for the screens'
   * in-memory list. Paged so the worker and the page never hold one huge copy of everything at once.
   * Pass back `next` to continue; `null` means that was the last page.
   */
  listEventsPage(cursor: number, limit: number): { events: LifeEvent[]; next: number | null } {
    const rows = this.sql.all<Row>(
      `SELECT rowid AS rid, ${LIST_COLUMNS} FROM event WHERE rowid > ? AND deleted_at IS NULL ORDER BY rowid LIMIT ?`,
      [cursor, limit],
    );
    const next = rows.length === limit ? Number(rows[rows.length - 1].rid) : null;
    for (const r of rows) delete r.rid;
    return { events: this.fold(rows.map(toEvent)), next };
  }

  getEvent(id: string): LifeEvent | null {
    const [r] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [id]);
    return r ? toEvent(r) : null;
  }

  saveEvent(input: EventInput): LifeEvent {
    const existing = input.id ? this.getEvent(input.id) : null;
    const occurred = input.occurred_at ? new Date(input.occurred_at) : new Date();
    if (Number.isNaN(occurred.getTime())) throw new Error('Date invalide');
    const measures = input.measures && Object.keys(input.measures).length ? input.measures : null;
    const endRaw = input.ended_at === undefined ? (existing?.ended_at ?? null) : input.ended_at;
    const ended = endRaw ? new Date(endRaw) : null;
    if (ended && (Number.isNaN(ended.getTime()) || ended.getTime() < occurred.getTime()))
      throw new Error('La fin doit suivre le début');
    const e: LifeEvent = {
      id: existing?.id ?? input.id ?? uuidv7(occurred.getTime() <= Date.now() ? Date.now() : occurred.getTime()),
      tile_id: input.tile_id,
      occurred_at: occurred.toISOString(),
      tz_offset: input.tz_offset ?? localOffset(occurred),
      measures,
      note: input.note?.trim() || null,
      ended_at: ended ? ended.toISOString() : null,
      source: existing?.source ?? null,
      created_at: existing?.created_at ?? nowIso(),
      updated_at: this.hlc.now(),
      deleted_at: null,
      device_id: this.deviceId,
    };
    this.upsert('event', { ...e, measures: measures ? JSON.stringify(measures) : null } as unknown as Row);
    return e;
  }

  /** Saves the demo tiles and their events in one go (see `demo.ts`). */
  loadDemo(demo: DemoTile[]): Tile[] {
    const saved: Tile[] = [];
    this.tx(() => {
      for (const d of demo) {
        const tile = this.saveTile(d.tile, d.fields);
        const fields = this.listFields(tile.id);
        for (const e of d.events) {
          const measures = e.values ? Object.fromEntries(e.values.map((v, i) => [fields[i].id, v])) : null;
          this.saveEvent({
            tile_id: tile.id,
            occurred_at: e.occurred_at,
            ended_at: e.ended_at,
            note: e.note,
            measures,
          });
        }
        saved.push(tile);
      }
    });
    return saved;
  }

  /**
   * Runs the import of a connector (`connectors/<id>/app/import.ts`, `importItems`): the store does not know
   * which connectors there are, nor what they bring.
   */
  importFrom(connector: string, ...args: unknown[]): unknown {
    const run = IMPORTERS[connector];
    if (!run) throw new Error(`no importer for ${connector}`);
    return run(this, ...args);
  }

  /**
   * Brings entries made from GPX / TCX / FIT files into a tile. An entry is recognised by its id
   * (from the file's content), so importing a file again adds nothing. Each item says what
   * happened to it, so the caller can attach the file to the entries that exist.
   */
  importTraces(
    tileId: string,
    items: TraceItem[],
    dryRun = false,
  ): { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] {
    const tile = this.liveTile(tileId);
    const out: { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] = [];
    this.tx(() => {
      for (const it of items) {
        const [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
        const source = JSON.stringify({ trace: it.trace, uid: it.uid, h: it.hash });
        const measures = it.measures ? JSON.stringify(it.measures) : null;
        if (!row) {
          if (this.isErased(it.id)) {
            out.push({ id: it.id, status: 'skipped' });
            continue;
          }
          out.push({ id: it.id, status: 'added' });
          if (!dryRun) {
            this.upsert('event', {
              id: it.id,
              tile_id: tileId,
              occurred_at: it.start,
              tz_offset: it.tz_offset,
              measures,
              note: it.note,
              ended_at: it.end,
              source,
              created_at: nowIso(),
              updated_at: this.hlc.now(),
              deleted_at: null,
              device_id: this.deviceId,
            });
          }
          continue;
        }
        if (row.deleted_at) {
          out.push({ id: it.id, status: 'skipped' });
          continue;
        }
        if (readTraceSource(row.source as string | null)?.h === it.hash) {
          out.push({ id: it.id, status: 'unchanged' });
          continue;
        }
        out.push({ id: it.id, status: 'updated' });
        if (!dryRun) {
          this.upsert(
            'event',
            this.stamp(row, { occurred_at: it.start, tz_offset: it.tz_offset, measures, ended_at: it.end, source }),
          );
        }
      }
    });
    return out;
  }

  // ---------- merging tiles ----------

  private liveEvents(tileId: string): Row[] {
    return this.sql.all<Row>('SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL', [tileId]);
  }

  /** Two entries are the same when they start and end together. */
  private static sameMoment = (e: Row) => `${e.occurred_at}|${e.ended_at ?? ''}`;

  /** What merging `sourceIds` into `targetId` would do, for the preview. Nothing is written. */
  previewMerge(targetId: string, sourceIds: string[]): MergePreviewSource[] {
    const seen = new Set(this.liveEvents(targetId).map(Store.sameMoment));
    return sourceIds.map((id) => {
      const rows = this.liveEvents(id);
      let duplicates = 0;
      for (const r of rows) {
        const k = Store.sameMoment(r);
        if (seen.has(k)) duplicates++;
        else seen.add(k);
      }
      return { id, name: this.getTile(id)?.name ?? '', entries: rows.length, duplicates };
    });
  }

  /**
   * Makes `targetId` hold the entries of the other tiles, which go to the trash (and come back
   * with `undoMerge`). Values follow `sources[].fields`; an entry the target already has at the same
   * moment stays behind, in the source's trash. Import rules that fed a source feed the target from
   * now on, so the next import lands there.
   */
  mergeTiles(targetId: string, sources: MergeSource[]): MergeResult {
    const target = this.liveTile(targetId);
    const ids = sources.map((s) => s.id).filter((id) => id !== targetId);
    const undoEvents: Row[] = [];
    const addedFields: string[] = [];
    let moved = 0;
    let duplicates = 0;
    const metaBefore = Object.fromEntries(MERGE_META.map((k) => [k, this.getMeta(k)]));
    this.tx(() => {
      const seen = new Set(this.liveEvents(targetId).map(Store.sameMoment));
      const targetFields = this.listFields(targetId);
      let order = targetFields.reduce((m, f) => Math.max(m, f.sort_order), 0);
      const mapping = new Map<string, Record<string, string | null>>();
      for (const src of sources) {
        if (!ids.includes(src.id)) continue;
        const dest: Record<string, string | null> = {};
        for (const f of this.listFields(src.id)) {
          const want = src.fields[f.id] === undefined ? 'new' : src.fields[f.id];
          if (want === 'new') {
            order += 1;
            const nf = {
              id: uuidv7(),
              tile_id: targetId,
              name: f.name,
              unit: f.unit,
              sort_order: order,
              created_at: nowIso(),
              updated_at: this.hlc.now(),
              deleted_at: null,
              device_id: this.deviceId,
            };
            this.upsert('tile_field', nf as unknown as Row);
            addedFields.push(nf.id);
            dest[f.id] = nf.id;
          } else {
            dest[f.id] = want !== null && this.listFields(targetId).some((x) => x.id === want) ? want : null;
          }
        }
        mapping.set(src.id, dest);
        // Values follow their unit: metres mapped to kilometres are divided by 1000.
        const factors: Record<string, number> = {};
        const targetNow = this.listFields(targetId);
        for (const f of this.listFields(src.id)) {
          const to = dest[f.id] ? targetNow.find((x) => x.id === dest[f.id]) : null;
          factors[f.id] = (to && unitFactor(f.unit, to.unit)) || 1;
        }
        for (const e of this.liveEvents(src.id)) {
          const k = Store.sameMoment(e);
          if (seen.has(k)) {
            duplicates++;
            continue;
          }
          seen.add(k);
          undoEvents.push(e);
          const old = e.measures ? (JSON.parse(String(e.measures)) as Record<string, number>) : null;
          let next: Record<string, number> | null = null;
          if (old) {
            for (const [fid, v] of Object.entries(old)) {
              const to = dest[fid];
              if (to) (next ??= {})[to] = Math.round(v * (factors[fid] ?? 1) * 1e6) / 1e6;
            }
          }
          this.upsert('event', this.stamp(e, { tile_id: targetId, measures: next ? JSON.stringify(next) : null }));
          moved++;
        }
      }
      for (const onMerge of ON_MERGE) onMerge(this, targetId, mapping);
      this.deleteTiles(ids);
    });
    return {
      moved,
      duplicates,
      undo: { target: targetId, sources: ids, events: undoEvents, addedFields, meta: metaBefore },
    };
  }

  /** Puts the entries, the tiles and what connectors remember (import rules) back as they were before the merge. */
  undoMerge(undo: MergeResult['undo']): void {
    this.tx(() => {
      for (const e of undo.events as Row[]) {
        this.upsert('event', this.stamp(e));
      }
      for (const id of undo.addedFields) {
        const [f] = this.sql.all<Row>('SELECT * FROM tile_field WHERE id = ?', [id]);
        if (f) this.upsert('tile_field', this.stamp(f, { deleted_at: nowIso() }));
      }
      this.restoreTiles(undo.sources);
      for (const [key, value] of Object.entries(undo.meta)) if (value !== null) this.setMeta(key, value);
    });
  }

  /** Trash: deleted tiles, newest first. */
  listDeletedTiles(): (Tile & { event_count: number })[] {
    return this.sql.all<Tile & { event_count: number }>(
      `SELECT t.*, (SELECT COUNT(*) FROM event e WHERE e.tile_id = t.id AND e.deleted_at = t.deleted_at) AS event_count
       FROM tile t WHERE t.deleted_at IS NOT NULL AND t.name <> ? ORDER BY t.deleted_at DESC`,
      [LEGACY_PURGED_NAME],
    );
  }

  /** Trash: events deleted one by one (their tile still exists). */
  listDeletedEvents(): DeletedEvent[] {
    return this.sql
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
  private erase(tbl: (typeof PURGE_TABLES)[number], id: string): void {
    this.tx(() => {
      this.sql.run(
        `INSERT INTO purge (id, tbl, updated_at, device_id, lifted) VALUES (?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, device_id = excluded.device_id, lifted = 0
         WHERE purge.lifted = 1`,
        [id, tbl, this.hlc.now(), this.deviceId],
      );
      this.applyPurge(tbl, id);
    });
  }

  private applyPurge(tbl: string, id: string): void {
    if (tbl === 'tile') {
      this.sql.run('DELETE FROM event WHERE tile_id = ?', [id]);
      this.sql.run('DELETE FROM tile_field WHERE tile_id = ?', [id]);
      this.sql.run('DELETE FROM tile WHERE id = ?', [id]);
    } else if (tbl === 'tile_field' || tbl === 'event' || tbl === 'attachment') {
      this.sql.run(`DELETE FROM ${tbl} WHERE id = ?`, [id]);
    }
  }

  /** Permanently deletes a tile from the trash, with its fields and events. */
  purgeTile(id: string): void {
    const [t] = this.sql.all<Row>('SELECT id FROM tile WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (t) this.erase('tile', id);
  }

  /** Permanently deletes an event from the trash. */
  purgeEvent(id: string): void {
    const [e] = this.sql.all<Row>('SELECT id FROM event WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (e) this.erase('event', id);
  }

  /**
   * Permanently deletes what has stayed in the trash for more than `days` days:
   * tiles, events and measure fields removed from a tile.
   */
  purgeExpiredTrash(days = TRASH_DAYS, now = Date.now()): number {
    return this.purgeTrash(new Date(now - days * 86_400_000).toISOString());
  }

  /**
   * Empties the trash at once: everything deleted is erased for good.
   * With `tileId`, only that tile's trash (its events and removed fields).
   */
  emptyTrash(tileId?: string): number {
    return this.purgeTrash(null, tileId);
  }

  /** Erases what has been in the trash since before `limit` (everything, if `limit` is null). */
  private purgeTrash(limit: string | null, tileId?: string): number {
    const before = (limit === null ? '' : ' AND deleted_at < ?') + (tileId ? ' AND tile_id = ?' : '');
    const args = [...(limit === null ? [] : [limit]), ...(tileId ? [tileId] : [])];
    let n = 0;
    this.tx(() => {
      const tiles = tileId
        ? []
        : this.sql.all<{ id: string }>(`SELECT id FROM tile WHERE (deleted_at IS NOT NULL${before}) OR name = ?`, [
            ...args,
            LEGACY_PURGED_NAME,
          ]);
      for (const { id } of tiles) this.erase('tile', id);
      for (const tbl of ['event', 'tile_field'] as const) {
        const rows = this.sql.all<{ id: string }>(`SELECT id FROM ${tbl} WHERE deleted_at IS NOT NULL${before}`, args);
        for (const { id } of rows) this.erase(tbl, id);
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
  restoreTile(id: string): void {
    const [t] = this.sql.all<Row>('SELECT * FROM tile WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (!t) return;
    const at = t.deleted_at;
    this.tx(() => {
      this.upsert('tile', this.stamp(t, { deleted_at: null }));
      for (const table of ['tile_field', 'event'] as const) {
        for (const r of this.sql.all<Row>(`SELECT * FROM ${table} WHERE tile_id = ? AND deleted_at = ?`, [id, at])) {
          this.upsert(table, this.stamp(r, { deleted_at: null }));
        }
      }
    });
  }

  deleteEvent(id: string): void {
    const [r] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [id]);
    if (!r) return;
    this.upsert('event', this.stamp(r, { deleted_at: nowIso() }));
  }

  /** Restores a deleted event (if its tile is not itself in the trash). */
  restoreEvent(id: string): void {
    const [r] = this.sql.all<Row>(
      `SELECT e.* FROM event e JOIN tile t ON t.id = e.tile_id
       WHERE e.id = ? AND e.deleted_at IS NOT NULL AND t.deleted_at IS NULL`,
      [id],
    );
    if (!r) return;
    this.upsert('event', this.stamp(r, { deleted_at: null }));
  }

  // ---------- same fact seen by several entries ----------

  /** The primary entry an entry points to (itself when it is not a secondary one). */
  private primaryOf(id: string): string {
    const [r] = this.sql.all<Row>('SELECT same_as FROM event WHERE id = ?', [id]);
    return r?.same_as ? String(r.same_as) : id;
  }

  /**
   * Says that `otherId` is the same fact as `primaryId` (two sources saw the same run, say): the
   * other entry is shown through the primary one, whose measures it completes. Both must live in
   * the same tile. Trees stay flat: whatever pointed at `otherId` now points at the primary.
   */
  linkEvents(primaryId: string, otherId: string): void {
    const root = this.primaryOf(primaryId);
    if (root === otherId) throw new Error('An event cannot be the same fact as itself');
    const [p] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [root]);
    const [o] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [otherId]);
    if (!p || !o) throw new Error('Event not found');
    if (p.tile_id !== o.tile_id) throw new Error('Both events must be in the same tile');
    for (const c of this.sql.all<Row>('SELECT * FROM event WHERE same_as = ?', [otherId]))
      this.upsert('event', this.stamp(c, { same_as: root }));
    this.upsert('event', this.stamp(o, { same_as: root }));
  }

  /** Makes an entry its own fact again. */
  unlinkEvent(id: string): void {
    const [r] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND same_as IS NOT NULL', [id]);
    if (r) this.upsert('event', this.stamp(r, { same_as: null }));
  }

  /** The live entries shown through `id` (its secondary ones), oldest first. */
  linkedEvents(id: string): LifeEvent[] {
    return this.sql
      .all<Row>('SELECT * FROM event WHERE same_as = ? AND deleted_at IS NULL ORDER BY occurred_at', [id])
      .map(toEvent);
  }

  /** Live entries of the same tile close in time to `id` that could be the same fact. */
  linkCandidates(id: string, withinMs = 6 * 3600_000): LifeEvent[] {
    const e = this.getEvent(id);
    if (!e || e.deleted_at || e.same_as) return [];
    const at = Date.parse(e.occurred_at);
    const from = new Date(at - withinMs).toISOString();
    const to = new Date(at + withinMs).toISOString();
    return this.sql
      .all<Row>(
        `SELECT * FROM event WHERE tile_id = ? AND id <> ? AND deleted_at IS NULL AND same_as IS NULL
         AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at`,
        [e.tile_id, id, from, to],
      )
      .map(toEvent);
  }

  // ---------- merge (import, sync) ----------

  /** Rows modified after an HLC timestamp (excluded), for sync. */
  changesSince(hlc: string): ChangeSet {
    const out = this.dataSince(hlc);
    out.purge = this.sql.all<Row>('SELECT * FROM purge WHERE updated_at > ? ORDER BY updated_at', [hlc]);
    out.attachment = this.sql.all<Row>(
      `SELECT ${ATTACHMENT_COLUMNS.join(', ')} FROM attachment WHERE updated_at > ? ORDER BY updated_at`,
      [hlc],
    );
    out.source_look = this.sql.all<Row>(
      `SELECT ${SOURCE_LOOK_COLUMNS.join(', ')} FROM source_look WHERE updated_at > ? ORDER BY updated_at`,
      [hlc],
    );
    return out;
  }

  /**
   * The local changes after `hlc`, oldest first, about `limit` rows at a time: every row of
   * the page's last timestamp comes with it, so `upTo` can be saved and the next page starts
   * right after it. The sync pushes page by page and never holds every change at once.
   */
  changesPage(hlc: string, limit: number): { changes: ChangeSet; upTo: string; more: boolean } {
    const tables = [...SYNC_TABLES, 'purge', 'attachment', 'source_look'] as const;
    const stamps: string[] = [];
    for (const t of tables)
      for (const r of this.sql.all<{ u: string }>(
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
    };
    const changes = {} as ChangeSet;
    for (const t of tables)
      changes[t] = this.sql.all<Row>(
        `SELECT ${cols[t]} FROM ${t} WHERE updated_at > ? AND updated_at <= ? ORDER BY updated_at`,
        [hlc, upTo],
      );
    return { changes, upTo, more };
  }

  private dataSince(hlc: string): ChangeSet {
    const out = {} as ChangeSet;
    for (const t of SYNC_TABLES) {
      out[t] = this.sql.all<Row>(`SELECT ${COLUMNS[t].join(', ')} FROM ${t} WHERE updated_at > ? ORDER BY updated_at`, [
        hlc,
      ]);
    }
    return out;
  }

  /** Greatest HLC timestamp known locally. */
  maxHlc(): string {
    let max = '';
    for (const t of [...SYNC_TABLES, 'purge', 'attachment', 'source_look']) {
      const [r] = this.sql.all<{ m: string | null }>(`SELECT max(updated_at) AS m FROM ${t}`);
      if (r?.m && r.m > max) max = r.m;
    }
    return max;
  }

  /** Columns added to the local tables since the last sync, as `table.column` (ADR 0001). */
  refill(): string[] {
    const raw = this.getMeta('refill');
    return raw ? (JSON.parse(raw) as string[]) : [];
  }

  setRefill(cols: string[]): void {
    this.setMeta('refill', JSON.stringify(cols));
  }

  /**
   * Merges rows that came from elsewhere (file, server).
   * Rule: an incoming row replaces the local one if its updated_at is greater. A column the
   * incoming row leaves out keeps its local value (an older writer does not know it, ADR 0001).
   * With `fill` (`table.column`), those columns also take the incoming value where the local
   * one is empty, whatever the dates: the refill after the app added them.
   * Idempotent and commutative.
   */
  merge(changes: Partial<ChangeSet>, opts: { fill?: string[] } = {}): MergeSummary {
    const fill = new Set(opts.fill ?? []);
    const summary: MergeSummary = { inserted: 0, updated: 0, ignored: 0, stillDeleted: 0, byTable: {}, reasons: {} };
    const why = (reason: string) => {
      summary.reasons![reason] = (summary.reasons![reason] ?? 0) + 1;
    };
    this.tx(() => {
      // Erasures first: an erased row never comes back, even a newer one.
      const p = { inserted: 0, updated: 0, ignored: 0 };
      for (const raw of changes.purge ?? []) {
        const row = sanitizePurge(raw);
        const [known] = row ? this.sql.all<Row>('SELECT updated_at FROM purge WHERE id = ?', [row.id]) : [];
        // One row per erased id: a newer one (a lift, or an erasure again) replaces the older.
        if (!row || (known && String(known.updated_at) >= String(row.updated_at))) {
          p.ignored++;
          continue;
        }
        this.sql.run(
          `INSERT INTO purge (${PURGE_COLUMNS.join(', ')}) VALUES (${PURGE_COLUMNS.map(() => '?').join(', ')})
           ON CONFLICT(id) DO UPDATE SET ${PURGE_COLUMNS.filter((c) => c !== 'id')
             .map((c) => `${c} = excluded.${c}`)
             .join(', ')}`,
          PURGE_COLUMNS.map((c) => row[c]),
        );
        if (row.lifted !== 1) this.applyPurge(String(row.tbl), String(row.id));
        this.hlc.receive(String(row.updated_at));
        p.inserted++;
      }
      summary.byTable.purge = p;
      for (const t of SYNC_TABLES) {
        const s = { inserted: 0, updated: 0, ignored: 0 };
        for (const raw of changes[t] ?? []) {
          const row = sanitize(t, raw);
          if (!row || this.isPurged(row)) {
            s.ignored++;
            why(`${t}: ${row ? 'erased for good' : 'invalid row'}`);
            continue;
          }
          const [cur] = this.sql.all<Row & { updated_at: string; deleted_at: string | null }>(
            `SELECT * FROM ${t} WHERE id = ?`,
            [row.id],
          );
          if (cur && cur.updated_at >= String(row.updated_at)) {
            const filled = COLUMNS[t].filter(
              (c) => fill.has(`${t}.${c}`) && cur[c] == null && row[c] != null && c in raw,
            );
            if (filled.length) {
              this.sql.run(`UPDATE ${t} SET ${filled.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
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
            this.upsert(
              t,
              row,
              COLUMNS[t].filter((c) => c in raw),
            );
          } catch (e) {
            s.ignored++;
            why(`${t}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
            continue;
          }
          this.hlc.receive(String(row.updated_at));
          if (cur) s.updated++;
          else s.inserted++;
        }
        summary.byTable[t] = s;
        summary.inserted += s.inserted;
        summary.updated += s.updated;
        summary.ignored += s.ignored;
      }
      const a = this.mergeAttachments(changes.attachment ?? []);
      summary.byTable.attachment = a;
      summary.inserted += a.inserted;
      summary.updated += a.updated;
      summary.ignored += a.ignored;
      const l = this.mergeSourceLooks(changes.source_look ?? []);
      summary.byTable.source_look = l;
      summary.inserted += l.inserted;
      summary.updated += l.updated;
      summary.ignored += l.ignored;
    });
    return summary;
  }

  /** The name and icon the user gave to each source of entries, by source key. */
  sourceLooks(): { id: string; name: string | null; icon: string | null }[] {
    return this.sql.all<{ id: string; name: string | null; icon: string | null }>(
      'SELECT id, name, icon FROM source_look',
    );
  }

  /** Sets the name and icon of a source (`hand`, `health`, `forge:<id>`…); both empty means the defaults. */
  setSourceLook(id: string, name: string | null, icon: string | null): void {
    const key = id.trim().slice(0, 100);
    if (!key) return;
    this.sql.run(
      `INSERT INTO source_look (${SOURCE_LOOK_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, updated_at = excluded.updated_at, device_id = excluded.device_id`,
      [
        key,
        clip(name?.trim() ?? '', MAX_LOOK_NAME) || null,
        clip(icon?.trim() ?? '', MAX_LOOK_ICON) || null,
        this.hlc.now(),
        this.deviceId,
      ],
    );
  }

  /** Looks from the sync: the newest write wins, like any other row. */
  private mergeSourceLooks(rows: Row[]): { inserted: number; updated: number; ignored: number } {
    const s = { inserted: 0, updated: 0, ignored: 0 };
    for (const raw of rows) {
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const at = typeof raw.updated_at === 'string' ? raw.updated_at : '';
      const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? clip(v.trim(), max) : null);
      if (!id || id.length > 100 || !at) {
        s.ignored++;
        continue;
      }
      const [cur] = this.sql.all<{ updated_at: string }>('SELECT updated_at FROM source_look WHERE id = ?', [id]);
      if (cur && cur.updated_at >= at) {
        s.ignored++;
        continue;
      }
      this.sql.run(
        `INSERT INTO source_look (${SOURCE_LOOK_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, updated_at = excluded.updated_at, device_id = excluded.device_id`,
        [id, text(raw.name, MAX_LOOK_NAME), text(raw.icon, MAX_LOOK_ICON), at, text(raw.device_id, 100) ?? ''],
      );
      this.hlc.receive(at);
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
  private mergeAttachments(rows: Row[]): { inserted: number; updated: number; ignored: number } {
    const s = { inserted: 0, updated: 0, ignored: 0 };
    for (const raw of rows) {
      const row = sanitizeAttachment(raw);
      if (!row || this.isPurged({ id: row.id, tile_id: row.event_id })) {
        s.ignored++;
        continue;
      }
      const [event] = this.sql.all('SELECT 1 FROM event WHERE id = ?', [row.event_id]);
      const [cur] = this.sql.all<{ updated_at: string }>('SELECT updated_at FROM attachment WHERE id = ?', [row.id]);
      if (!event || (cur && cur.updated_at >= String(row.updated_at))) {
        s.ignored++;
        continue;
      }
      const cols = ATTACHMENT_COLUMNS;
      this.sql.run(
        `INSERT INTO attachment (${cols.join(', ')}, uploaded, held) VALUES (${cols.map(() => '?').join(', ')}, 1, 0)
         ON CONFLICT(id) DO UPDATE SET ${cols
           .filter((c) => c !== 'id' && c in raw)
           .map((c) => `${c} = excluded.${c}`)
           .join(', ')}`,
        cols.map((c) => row[c] ?? null),
      );
      this.hlc.receive(String(row.updated_at));
      if (cur) s.updated++;
      else s.inserted++;
    }
    return s;
  }

  /** Has the row, or its tile, been erased permanently? (also used by the connectors' importers). */
  isPurged(row: Row): boolean {
    const ids = [row.id, row.tile_id].filter((v): v is string => typeof v === 'string');
    return (
      this.sql.all(`SELECT 1 FROM purge WHERE lifted = 0 AND id IN (${ids.map(() => '?').join(', ')})`, ids).length > 0
    );
  }

  /**
   * What a file brings that was erased for good, by tile: the name, how many events, and the
   * erased ids to lift to bring it back (the tile's own, and its events').
   */
  erasedIn(changes: Partial<ChangeSet>): ErasedGroup[] {
    const groups = new Map<string, ErasedGroup>();
    const group = (tileId: string): ErasedGroup => {
      let g = groups.get(tileId);
      if (!g) groups.set(tileId, (g = { tile_id: tileId, name: '', events: 0, ids: [] }));
      return g;
    };
    for (const t of changes.tile ?? []) {
      const g = group(String(t.id));
      g.name = String(t.name ?? '');
      if (this.isErased(String(t.id))) g.ids.push(String(t.id));
    }
    for (const t of ['tile_field', 'event'] as const) {
      for (const r of changes[t] ?? []) {
        const id = String(r.id);
        if (!this.isErased(id) && !(typeof r.tile_id === 'string' && this.isErased(r.tile_id))) continue;
        const g = group(String(r.tile_id));
        if (this.isErased(id)) g.ids.push(id);
        if (this.isErased(String(r.tile_id)) && !g.ids.includes(String(r.tile_id))) g.ids.push(String(r.tile_id));
        if (t === 'event') g.events++;
      }
    }
    return [...groups.values()]
      .filter((g) => g.ids.length > 0)
      .map((g) => ({
        ...g,
        // An event erased alone: its tile is not in the file, so name it from this device.
        name:
          g.name || this.sql.all<{ name: string }>('SELECT name FROM tile WHERE id = ?', [g.tile_id])[0]?.name || '',
      }));
  }

  /** Lifts the erasure of these ids: what a file brings can be added again. Propagates like any change. */
  liftErasures(ids: string[]): number {
    let n = 0;
    this.tx(() => {
      for (const id of ids) {
        if (!this.isErased(id)) continue;
        this.sql.run('UPDATE purge SET lifted = 1, updated_at = ?, device_id = ? WHERE id = ?', [
          this.hlc.now(),
          this.deviceId,
          id,
        ]);
        n++;
      }
    });
    return n;
  }

  /** Has this id been erased for good (and not lifted since)? */
  isErased(id: string): boolean {
    return this.sql.all('SELECT 1 FROM purge WHERE lifted = 0 AND id = ?', [id]).length > 0;
  }

  /**
   * Also used by the connectors' importers. `update` lists the columns an existing row takes
   * (all by default); a new row always gets every column, empty where `row` has none.
   */
  upsert(table: SyncTable, row: Row, update: readonly string[] = COLUMNS[table]): void {
    const cols = COLUMNS[table];
    const set = update
      .filter((c) => c !== 'id')
      .map((c) => `${c} = excluded.${c}`)
      .join(', ');
    this.sql.run(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
       ON CONFLICT(id) DO UPDATE SET ${set}`,
      cols.map((c) => row[c] ?? null),
    );
  }

  private depth = 0;
  /** Also used by the connectors' importers. */
  tx(fn: () => void): void {
    if (this.depth > 0) {
      fn();
      return;
    }
    this.depth++;
    this.sql.exec('BEGIN');
    try {
      fn();
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }

  // ---------- export ----------

  /** All syncable rows (including deleted ones, to propagate the deletions). */
  snapshot(only?: string[]): ChangeSet {
    const all = this.dataSince('');
    if (!only) return all;
    // A partial export carries nothing that was deleted, not even the markers that propagate deletions.
    const keep = new Set(only);
    const live = <T extends Row>(rows: T[], key: string) =>
      rows.filter((r) => r.deleted_at == null && keep.has(String(r[key])));
    return {
      ...all,
      tile: live(all.tile, 'id'),
      tile_field: live(all.tile_field, 'tile_id'),
      event: live(all.event, 'tile_id'),
    };
  }

  exportJson(only?: string[]): JsonExport {
    const s = this.snapshot(only);
    return {
      format: 'lifelog',
      schema_version: SCHEMA_VERSION,
      exported_at: nowIso(),
      tiles: s.tile,
      tile_fields: s.tile_field,
      events: s.event.map((e) => ({ ...e, measures: e.measures ? JSON.parse(String(e.measures)) : null })),
    };
  }

  /** Fills an empty database (export file) with the data, or only with the given tiles' (live rows). */
  writeExport(target: Sql, only?: string[]): void {
    target.exec(DATA_SCHEMA);
    const meta = new Store.Meta(target);
    meta.set('schema_version', String(SCHEMA_VERSION));
    meta.set('app_version', APP_VERSION);
    meta.set('exported_at', nowIso());
    meta.set('device_id', this.deviceId);
    meta.set('created_at', this.getMeta('created_at') ?? nowIso());
    const s = this.snapshot(only);
    target.exec('BEGIN');
    for (const t of SYNC_TABLES) {
      const cols = COLUMNS[t];
      for (const row of s[t]) {
        target.run(
          `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          cols.map((c) => row[c] ?? null),
        );
      }
    }
    target.exec('COMMIT');
    this.writeReadable(target, only);
  }

  /**
   * The readable layer (tags, one row per measure, attachments, source looks, a view): built by the
   * SQL file the server runs too, from the rows just written. Only live rows, whatever `only` says.
   */
  private writeReadable(target: Sql, only?: string[]): void {
    target.exec(EXPORT_DERIVED);
    const files = this.sql.all<Row>(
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
    // A source's name belongs to the whole account, not to some tiles: a partial export leaves it out.
    if (!only) {
      for (const l of this.sql.all<Row>('SELECT id, name, icon FROM source_look ORDER BY id'))
        target.run('INSERT INTO source_look VALUES (?, ?, ?)', [l.id, l.name ?? null, l.icon ?? null]);
    }
    target.exec('COMMIT');
  }

  private static Meta = class {
    constructor(private readonly sql: Sql) {}
    set(key: string, value: string) {
      this.sql.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
        key,
        value,
      ]);
    }
  };
}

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
  if (!tables.has('tile') || !tables.has('event')) throw new Error("Ce fichier n'est pas un export LifeLog.");
  if (tables.has('meta')) {
    const [v] = src.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'");
    if (v && Number(v.value) > SCHEMA_VERSION)
      throw new Error("Ce fichier vient d'une version plus récente de LifeLog.");
  }
  const out = {} as ChangeSet;
  for (const t of SYNC_TABLES) {
    out[t] = tables.has(t) ? src.all<Row>(`SELECT * FROM ${t}`) : [];
  }
  return out;
}

/**
 * A database made before counters were called tiles: rename its tables and columns in place, so
 * that nothing stored on this device is lost.
 */
function upgradeLegacyTables(sql: Sql): void {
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
  if (!d || d.format !== 'lifelog') throw new Error("Ce fichier n'est pas un export LifeLog.");
  if ((d.schema_version ?? 0) > SCHEMA_VERSION)
    throw new Error("Ce fichier vient d'une version plus récente de LifeLog.");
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
  };
}

function sanitizeAttachment(raw: Row): Row | null {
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

function sanitizePurge(raw: Row): Row | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, tbl, updated_at, device_id, lifted } = raw;
  if (typeof id !== 'string' || !id || typeof updated_at !== 'string' || !updated_at || typeof device_id !== 'string')
    return null;
  if (!PURGE_TABLES.includes(tbl as (typeof PURGE_TABLES)[number])) return null;
  return { id, tbl, updated_at, device_id, lifted: lifted === 1 ? 1 : 0 };
}

function isTagList(s: string): boolean {
  try {
    return Array.isArray(JSON.parse(s));
  } catch {
    return false;
  }
}

/** Keeps only the known columns, checks the bare minimum. */
function sanitize(table: SyncTable, raw: Row): Row | null {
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
