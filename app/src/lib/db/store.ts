import { coded } from '../errors';
import type { DemoTile } from '../demo';
import {
  ADDED_COLUMNS,
  ATTACHMENT_ADDED,
  COLUMNS,
  DATA_SCHEMA,
  LOCAL_SCHEMA,
  PURGE_SCHEMA,
  PURGE_TABLES,
  SCHEMA_VERSION,
  SOURCE_LOOK_COLUMNS,
  TAG_ORDER_COLUMNS,
  TAG_ORDER_ADDED,
  SYNCED_TABLES,
  type DataTable,
} from './schema';
import { ensureRouteIndex } from './route-map';
import { buildView, summaryOf, type TileView } from '../domain/view';
import { dayKey } from '../domain/time';
import { overviewOfTile, overviewRange, type Overview, type OverviewPeriod } from '../domain/overview';
import { dayTotals } from '../domain/days';
import { evDay } from '../domain/stats';
import { isSpan } from '../domain/span';
import { originGroup } from '../origin-group';
import { displayFlags, validDisplay } from '../domain/display';
import { MAX_TAG_LENGTH, normalizeTags, tagColumns, tagsOf } from '../domain/tags';
import type { MergePreviewSource, MergeResult, MergeSource } from '../domain/merge';
import { Hlc } from './hlc';
import { newDeviceId, uuidv7 } from './ids';
import type { Sql } from './sql';
import type { TagRow } from '../types';
import * as exportWrite from './export-write';
import * as syncMerge from './sync-merge';
import { finderBySource } from './moved';
import * as tileMerge from './tile-merge';
import * as trash from './trash';
import * as sameFact from './same-fact';
import * as search from './search';
import { upgradeLegacyTables } from './export-read';
import { upgrade } from './upgrades';
export { readSqliteExport, readJsonExport } from './export-read';
import {
  nowIso,
  IMPORTERS,
  TRASH_DAYS,
  localOffset,
  MAX_LOOK_NAME,
  MAX_LOOK_ICON,
  clip,
  LIST_COLUMNS,
  toEvent,
  ALSO_SQL,
  type JsonExport,
  type DeletedEvent,
  type TileDetail,
} from './common';
export { TRASH_DAYS, purgeDate, localOffset, type DeletedEvent, type JsonExport, type TileDetail } from './common';
import { MANIFESTS, originGroupSql, sourceKindSql } from '../connectors/manifest';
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

export const APP_VERSION = '0.57.0'; // x-release-please-version

/**
 * Access to LifeLog data. The worker calls this facade only; its parts live in their own modules
 * (ADR 0008), each method below calling its part: `sync-merge.ts` (changes to push, merging what was
 * pulled), `trash.ts`, `tile-merge.ts`, `same-fact.ts`, `export-write.ts` and `export-read.ts`.
 * New code goes in the module of its subject. Their docs are there.
 * All writes go through here,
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
    ensureRouteIndex(sql);
    const attCols = sql.all<{ name: string }>('PRAGMA table_info(attachment)').map((c) => c.name);
    for (const { column, type } of ATTACHMENT_ADDED)
      if (!attCols.includes(column)) sql.exec(`ALTER TABLE attachment ADD COLUMN ${column} ${type}`);
    const tagCols = sql.all<{ name: string }>('PRAGMA table_info(tag_order)').map((c) => c.name);
    for (const { column, type } of TAG_ORDER_ADDED)
      if (!tagCols.includes(column)) sql.exec(`ALTER TABLE tag_order ADD COLUMN ${column} ${type}`);
    upgrade(sql);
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
    for (const t of SYNCED_TABLES) {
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
    if (!t) throw coded('err.tile_unknown');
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
    // The renamed tag keeps its place among the chips, and the old name stops existing.
    const old = this.tagRows().find((r) => r.id === from.trim().toLowerCase());
    if (old) {
      this.putTag(target, old.position, old.deleted);
      if (old.id !== target.toLowerCase()) this.putTag(old.name ?? old.id, old.position, 1);
    }
    return this.rewriteTag(from, (tags) =>
      normalizeTags(tags.map((x) => (x.toLowerCase() === from.trim().toLowerCase() ? target : x))),
    );
  }

  /** Removes a tag from every tile that has it (the tiles themselves stay). Returns the tiles changed. */
  deleteTag(name: string): number {
    // A tag created without a tile stops existing too (the row stays, marked deleted).
    const row = this.tagRows().find((r) => r.id === name.trim().toLowerCase());
    if (row && !row.deleted) this.putTag(row.name ?? row.id, row.position, 1);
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
  tagSources(tags: Record<string, string | undefined>): number {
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
   * primary one, which also learns their sources. The primary wins; a secondary only fills what it lacks, oldest secondary first. Only direct, flat links
   * count: if two devices link in opposite ways (a cycle or a chain), every entry of it stays visible.
   */
  folding(ids?: string[]): { hidden: Set<string>; extra: Map<string, sameFact.Folded[]> } {
    return sameFact.folding(this, ids);
  }

  /** Folds the entries in hand; `all` when they are every entry (no need to name them). */
  private fold(events: LifeEvent[], all = false): LifeEvent[] {
    return sameFact.fold(this, events, all);
  }

  searchEvents(query: string, limit: number): search.EventHits {
    return search.searchEvents(this.sql, query, limit);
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
   * The month or year overview (ADR 0085), one tile at a time like the home screen. `key`: the
   * period, null for the current one.
   */
  overview(period: OverviewPeriod, key: string | null, now: number): Overview {
    const tz = localOffset(new Date(now));
    const range = overviewRange(period, key, dayKey(now, tz));
    const nowIso = new Date(now).toISOString();
    const out: Overview = { range, rows: [], highlights: [], hasOlder: false };
    for (const tr of this.listTiles()) {
      const events = this.tileEventsOf(tr.id, nowIso);
      // An entry older than the period, even when the tile has nothing to show around it.
      out.hasOlder ||= events.some((e) => evDay(e) < range.from);
      const part = overviewOfTile(tr, this.listFields(tr.id), events, range, now);
      if (!part) continue;
      out.rows.push(part.row);
      out.highlights.push(...part.highlights);
    }
    return out;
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
   * most: the journal reads them a page at a time. Entries of the origin groups in `hide` are left out.
   */
  pastEvents(tileId: string, now: number, limit: number, hide: readonly string[] = []): LifeEvent[] {
    const { where, args } = this.journalRows(tileId, now, hide);
    const rows = this.sql.all<Row>(`SELECT * FROM event WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT ?`, [
      ...args,
      Math.floor(limit),
    ]);
    return this.fold(rows.map(toEvent));
  }

  /**
   * One entry of the journal among its neighbours, oldest first: at most `reach` on each side.
   * `null` when it is not a row of the journal (deleted, planned, folded into another one).
   */
  journalAround(
    tileId: string,
    eventId: string,
    now: number,
    hide: readonly string[] = [],
    reach = 6,
  ): { events: LifeEvent[]; at: number } | null {
    const { where, args } = this.journalRows(tileId, now, []);
    const [mine] = this.sql.all<Row>(`SELECT * FROM event WHERE ${where} AND id = ?`, [...args, eventId]);
    if (!mine) return null;
    const rows = this.journalRows(tileId, now, hide);
    const side = (cmp: '<' | '>', order: 'DESC' | 'ASC') =>
      this.sql.all<Row>(
        `SELECT * FROM event WHERE ${rows.where} AND (occurred_at, id) ${cmp} (?, ?)
         ORDER BY occurred_at ${order}, id ${order} LIMIT ?`,
        [...rows.args, mine.occurred_at, mine.id, reach],
      );
    const older = side('<', 'DESC').reverse();
    const events = this.fold([...older, mine, ...side('>', 'ASC')].map(toEvent));
    return { events, at: events.findIndex((e) => e.id === eventId) };
  }

  /** The rows of a tile's journal: past, finished, of a shown origin, each fact once. */
  private journalRows(tileId: string, now: number, hide: readonly string[]) {
    const nowIso = new Date(now).toISOString();
    const tile = this.getTile(tileId);
    const spans = !!tile && isSpan(tile);
    return {
      where: `tile_id = ? AND deleted_at IS NULL AND occurred_at <= ?
       ${spans ? 'AND ended_at IS NOT NULL AND ended_at <= ?' : ''}
       -- An entry folded into another one (see folding) is not a row of the journal: leave it
       -- out before the limit, or a page would come out short.
       AND NOT EXISTS (SELECT 1 FROM event r WHERE r.id = event.same_as AND r.deleted_at IS NULL
                       AND r.same_as IS NULL AND r.tile_id = event.tile_id)
       ${hide.length ? `AND (${originGroupSql()}) NOT IN (${hide.map(() => '?').join(',')})` : ''}`,
      args: [tileId, nowIso, ...(spans ? [nowIso] : []), ...hide],
    };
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
   * One entry per tile and origin group (a calendar, a forge account, Apple Health: see `originGroup`): enough to
   * name where a tile's entries come from without reading them all.
   */
  originSamples(): { tile_id: string; source: string }[] {
    return this.sql.all<{ tile_id: string; source: string }>(
      `SELECT tile_id, source FROM event WHERE deleted_at IS NULL AND source IS NOT NULL
       GROUP BY tile_id, ${originGroupSql()}`,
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
    if (Number.isNaN(occurred.getTime())) throw coded('err.date_invalid');
    const measures = input.measures && Object.keys(input.measures).length ? input.measures : null;
    const endRaw = input.ended_at === undefined ? (existing?.ended_at ?? null) : input.ended_at;
    const ended = endRaw ? new Date(endRaw) : null;
    if (ended && (Number.isNaN(ended.getTime()) || ended.getTime() < occurred.getTime()))
      throw coded('err.end_before_start');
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
   * (from the file's content), so importing a file again adds nothing. One that came with a merged
   * tile is recognised by its file and left as it is (ADR 0066). Each item says what happened to it, so the caller can attach the file to the entries that exist.
   */
  importTraces(
    tileId: string,
    items: TraceItem[],
    dryRun = false,
  ): { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] {
    const tile = this.liveTile(tileId);
    const out: { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] = [];
    const moved = finderBySource(
      this,
      tileId,
      '$.trace',
      items.map((it) => it.uid),
    );
    this.tx(() => {
      for (const it of items) {
        const [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
        const other = row ? undefined : moved(it.trace, it.uid);
        if (other) {
          out.push({ id: String(other.id), status: other.deleted_at ? 'skipped' : 'unchanged' });
          continue;
        }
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

  liveEvents(tileId: string): Row[] {
    return tileMerge.liveEvents(this, tileId);
  }

  /** What merging `sourceIds` into `targetId` would do, for the preview. Nothing is written. */
  previewMerge(targetId: string, sourceIds: string[]): MergePreviewSource[] {
    return tileMerge.previewMerge(this, targetId, sourceIds);
  }

  /**
   * Makes `targetId` hold the entries of the other tiles, which go to the trash (and come back
   * with `undoMerge`). Values follow `sources[].fields`; an entry the target already has at the same
   * moment stays behind, in the source's trash. Import rules that fed a source feed the target from
   * now on, so the next import lands there.
   */
  mergeTiles(targetId: string, sources: MergeSource[]): MergeResult {
    return tileMerge.mergeTiles(this, targetId, sources);
  }

  /** Puts the entries, the tiles and what connectors remember (import rules) back as they were before the merge. */
  undoMerge(undo: MergeResult['undo']): void {
    tileMerge.undoMerge(this, undo);
  }

  /** Trash: deleted tiles, newest first. */
  listDeletedTiles(): (Tile & { event_count: number })[] {
    return trash.listDeletedTiles(this);
  }

  /** Trash: events deleted one by one (their tile still exists). */
  listDeletedEvents(): DeletedEvent[] {
    return trash.listDeletedEvents(this);
  }

  /**
   * Physically erases a row (and, for a tile, its fields and events).
   * Only its id is recorded in `purge`, to propagate the erasure.
   */
  erase(tbl: (typeof PURGE_TABLES)[number], id: string): void {
    trash.erase(this, tbl, id);
  }

  applyPurge(tbl: string, id: string): void {
    trash.applyPurge(this, tbl, id);
  }

  /** Permanently deletes a tile from the trash, with its fields and events. */
  purgeTile(id: string): void {
    trash.purgeTile(this, id);
  }

  /** Permanently deletes an event from the trash. */
  purgeEvent(id: string): void {
    trash.purgeEvent(this, id);
  }

  /**
   * Permanently deletes what has stayed in the trash for more than `days` days:
   * tiles, events and measure fields removed from a tile.
   */
  purgeExpiredTrash(days = TRASH_DAYS, now = Date.now()): number {
    return trash.purgeExpiredTrash(this, days, now);
  }

  /**
   * Empties the trash at once: everything deleted is erased for good.
   * With `tileId`, only that tile's trash (its events and removed fields).
   */
  emptyTrash(tileId?: string): number {
    return trash.emptyTrash(this, tileId);
  }

  /** Erases what has been in the trash since before `limit` (everything, if `limit` is null). */
  purgeTrash(limit: string | null, tileId?: string): number {
    return trash.purgeTrash(this, limit, tileId);
  }

  /**
   * Restores a deleted tile, with the fields and events deleted at the same time
   * (same deleted_at). Events deleted one by one earlier stay deleted.
   * The rows get a new timestamp: the restore wins the merge and syncs.
   */
  restoreTile(id: string): void {
    trash.restoreTile(this, id);
  }

  deleteEvent(id: string): void {
    trash.deleteEvent(this, id);
  }

  /** Restores a deleted event (if its tile is not itself in the trash). */
  restoreEvent(id: string): void {
    trash.restoreEvent(this, id);
  }

  // ---------- same fact seen by several entries ----------

  /** The primary entry an entry points to (itself when it is not a secondary one). */
  primaryOf(id: string): string {
    return sameFact.primaryOf(this, id);
  }

  /**
   * Says that `otherId` is the same fact as `primaryId` (two sources saw the same run, say): the
   * other entry is shown through the primary one, whose measures it completes. Both must live in
   * the same tile. Trees stay flat: whatever pointed at `otherId` now points at the primary.
   */
  linkEvents(primaryId: string, otherId: string): void {
    sameFact.linkEvents(this, primaryId, otherId);
  }

  /** Makes an entry its own fact again. */
  unlinkEvent(id: string): void {
    sameFact.unlinkEvent(this, id);
  }

  /** The live entries shown through `id` (its secondary ones), oldest first. */
  linkedEvents(id: string): LifeEvent[] {
    return sameFact.linkedEvents(this, id);
  }

  /** Live entries of the same tile close in time to `id` that could be the same fact. */
  linkCandidates(id: string, withinMs = 6 * 3600_000): LifeEvent[] {
    return sameFact.linkCandidates(this, id, withinMs);
  }

  // ---------- merge (import, sync) ----------

  /** Rows modified after an HLC timestamp (excluded), for sync. */
  changesSince(hlc: string): ChangeSet {
    return syncMerge.changesSince(this, hlc);
  }

  /**
   * The local changes after `hlc`, oldest first, about `limit` rows at a time: every row of
   * the page's last timestamp comes with it, so `upTo` can be saved and the next page starts
   * right after it. The sync pushes page by page and never holds every change at once.
   */
  changesPage(hlc: string, limit: number): { changes: ChangeSet; upTo: string; more: boolean } {
    return syncMerge.changesPage(this, hlc, limit);
  }

  dataSince(hlc: string): ChangeSet {
    return syncMerge.dataSince(this, hlc);
  }

  /** Greatest HLC timestamp known locally. */
  maxHlc(): string {
    return syncMerge.maxHlc(this);
  }

  /** Columns added to the local tables since the last sync, as `table.column` (ADR 0001). */
  refill(): string[] {
    return syncMerge.refill(this);
  }

  setRefill(cols: string[]): void {
    syncMerge.setRefill(this, cols);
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
    return syncMerge.merge(this, changes, opts);
  }

  /** The name and icon the user gave to each source of entries, by source key. */
  sourceLooks(): { id: string; name: string | null; icon: string | null }[] {
    return this.sql.all<{ id: string; name: string | null; icon: string | null }>(
      'SELECT id, name, icon FROM source_look',
    );
  }

  /** Sets the name and icon of a source (`hand`, a connector's key such as `forge:<id>`…); both empty means the defaults. */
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

  /** Every tag row: the place of a tag among the home chips, and the tags created without a tile. */
  tagRows(): TagRow[] {
    return this.sql.all<TagRow>('SELECT id, name, position, deleted FROM tag_order ORDER BY position, id');
  }

  /** Writes one tag row (the newest write wins on sync). */
  private putTag(name: string, position: number, deleted = 0): void {
    const clean = name.trim().slice(0, MAX_TAG_LENGTH);
    const key = clean.toLowerCase();
    if (!key) return;
    this.sql.run(
      `INSERT INTO tag_order (${TAG_ORDER_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, position = excluded.position, deleted = excluded.deleted,
         updated_at = excluded.updated_at, device_id = excluded.device_id`,
      [key, clean, position, deleted, this.hlc.now(), this.deviceId],
    );
  }

  /** Puts the tags in this order (the names given, first to last); tags left out keep what they had, after these. */
  setTagOrder(names: string[]): void {
    this.tx(() => names.forEach((name, i) => this.putTag(name, i)));
  }

  /**
   * Creates a tag no tile carries yet, last in the order. False when it already exists (on a tile, or
   * created before); a deleted one comes back.
   */
  createTag(name: string): boolean {
    const [tag] = normalizeTags([name]);
    if (!tag) return false;
    const key = tag.toLowerCase();
    const rows = this.tagRows();
    if (rows.some((r) => r.id === key && !r.deleted)) return false;
    if (this.listTiles({ includeArchived: true }).some((t) => tagsOf(t).some((x) => x.toLowerCase() === key)))
      return false;
    this.putTag(
      tag,
      rows.reduce((m, r) => Math.max(m, r.position + 1), 0),
    );
    return true;
  }

  mergeTagOrders(rows: Row[]): { inserted: number; updated: number; ignored: number } {
    return syncMerge.mergeTagOrders(this, rows);
  }

  mergeSourceLooks(rows: Row[]): { inserted: number; updated: number; ignored: number } {
    return syncMerge.mergeSourceLooks(this, rows);
  }

  /**
   * Rows of attached files from the sync. The content is not here: such a row is marked as
   * held by the server only, and read from it when opened. A row whose entry is unknown or
   * erased, or that was erased itself, is ignored.
   */
  mergeAttachments(rows: Row[]): { inserted: number; updated: number; ignored: number } {
    return syncMerge.mergeAttachments(this, rows);
  }

  /** Has the row, or its tile, been erased permanently? (also used by the connectors' importers). */
  isPurged(row: Row): boolean {
    return syncMerge.isPurged(this, row);
  }

  /**
   * What a file brings that was erased for good, by tile: the name, how many events, and the
   * erased ids to lift to bring it back (the tile's own, and its events').
   */
  erasedIn(changes: Partial<ChangeSet>): ErasedGroup[] {
    return syncMerge.erasedIn(this, changes);
  }

  /** Lifts the erasure of these ids: what a file brings can be added again. Propagates like any change. */
  liftErasures(ids: string[]): number {
    return syncMerge.liftErasures(this, ids);
  }

  /** Has this id been erased for good (and not lifted since)? */
  isErased(id: string): boolean {
    return syncMerge.isErased(this, id);
  }

  /**
   * Also used by the connectors' importers. `update` lists the columns an existing row takes
   * (all by default); a new row always gets every column, empty where `row` has none.
   */
  upsert(table: DataTable, row: Row, update: readonly string[] = COLUMNS[table]): void {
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
    return exportWrite.snapshot(this, only);
  }

  exportJson(only?: string[]): JsonExport {
    return exportWrite.exportJson(this, only);
  }

  /** Fills an empty database (export file) with the data, or only with the given tiles' (live rows). */
  writeExport(target: Sql, only?: string[]): void {
    exportWrite.writeExport(this, target, only);
  }

  /**
   * The readable layer (tags, one row per measure, attachments, source looks, a view): built by the
   * SQL file the server runs too, from the rows just written. Only live rows, whatever `only` says.
   */
  writeReadable(target: Sql, only?: string[]): void {
    exportWrite.writeReadable(this, target, only);
  }
}
