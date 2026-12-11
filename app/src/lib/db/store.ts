import type { DemoTracker } from '../demo';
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
import { buildView, summaryOf, type TrackerView } from '../domain/view';
import { displayFlags, validDisplay } from '../domain/display';
import { unitFactor } from '../domain/units';
import { MAX_TAG_LENGTH, normalizeTags, tagColumns, tagsOf } from '../domain/tags';
import type { MergePreviewSource, MergeResult, MergeSource } from '../domain/merge';
import { Hlc } from './hlc';
import { newDeviceId, uuidv7 } from './ids';
import type { Sql } from './sql';
import EXPORT_DERIVED from './export-derived.sql?raw';
import { MANIFESTS, sourceKindSql } from '../connectors/manifest';
import { readHealthSource, type HealthImportSummary, type HealthItem } from '@connectors/health/app/plan';
import { readTraceSource, type TraceItem } from '../io/trace-import';
import type { LichessItem } from '@connectors/lichess/app/io';
import {
  readSource,
  type CalendarImportSummary,
  type CalendarItem,
  type EventSource,
} from '@connectors/calendar/app/ics';
import type {
  ChangeSet,
  EventInput,
  FieldInput,
  LifeEvent,
  MergeSummary,
  Row,
  Tracker,
  TrackerField,
  TrackerInput,
} from '../types';

export const APP_VERSION = '0.32.0'; // x-release-please-version

/** JSON export format. */
export interface JsonExport {
  format: 'lifelog';
  schema_version: number;
  exported_at: string;
  trackers: Row[];
  tracker_fields: Row[];
  events: Array<Omit<Row, 'measures'> & { measures: Record<string, number> | null }>;
}

const nowIso = () => new Date().toISOString();

/**
 * Old marker of permanently deleted trackers (rows emptied but kept).
 * Those rows are now erased for good at startup.
 */
const LEGACY_PURGED_NAME = '∅';

/** Deleted event (trash), with the tracker it belongs to. */
export type DeletedEvent = LifeEvent & { tracker_name: string; tracker_icon: string | null };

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

/** What the screens keep of each event in memory: the sync stamps stay in the database. */
const LIST_COLUMNS = 'id, tracker_id, occurred_at, tz_offset, measures, note, ended_at, source, created_at';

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

  constructor(private readonly sql: Sql) {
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
      sql.exec(`INSERT INTO purge SELECT id, tbl, updated_at, device_id FROM purge_old`);
      sql.exec(`DROP TABLE purge_old`);
    }
    for (const { table, column, type } of ADDED_COLUMNS) {
      const cols = sql.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
      if (!cols.includes(column)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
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

  // ---------- trackers ----------

  listTrackers(opts: { includeArchived?: boolean } = {}): Tracker[] {
    const where = opts.includeArchived ? 'deleted_at IS NULL' : 'deleted_at IS NULL AND archived_at IS NULL';
    return this.sql.all<Tracker>(`SELECT * FROM tracker WHERE ${where} ORDER BY sort_order, created_at`);
  }

  getTracker(id: string): Tracker | null {
    const [t] = this.sql.all<Tracker>('SELECT * FROM tracker WHERE id = ? AND deleted_at IS NULL', [id]);
    return t ?? null;
  }

  /** The tracker, or a throw when it is missing or in the trash. */
  private liveTracker(id: string): Tracker {
    const t = this.getTracker(id);
    if (!t) throw new Error('Compteur introuvable');
    return t;
  }

  /** `row` with `patch` applied and stamped as changed now by this device. */
  private stamp<T extends object>(row: T, patch: Record<string, unknown> = {}): Row {
    return { ...row, ...patch, updated_at: this.hlc.now(), device_id: this.deviceId } as unknown as Row;
  }

  listFields(trackerId?: string): TrackerField[] {
    return trackerId
      ? this.sql.all<TrackerField>(
          'SELECT * FROM tracker_field WHERE tracker_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at',
          [trackerId],
        )
      : this.sql.all<TrackerField>(
          'SELECT * FROM tracker_field WHERE deleted_at IS NULL ORDER BY sort_order, created_at',
        );
  }

  /**
   * The tags a saved tracker ends up with: `tagList` when given; else `grp` (a single tag, as the importers
   * pass it) unless the tracker already starts with it, in which case its tags are kept; else unchanged.
   */
  private tagsFromInput(input: TrackerInput, existing: Tracker | null): string[] {
    const current = existing ? tagsOf(existing) : [];
    if (input.tagList !== undefined) return input.tagList ?? [];
    if (input.grp === undefined) return current;
    const grp = input.grp?.trim() || null;
    return grp === (current[0] ?? null) ? current : grp ? [grp] : [];
  }

  /** Creates or modifies a tracker and its measure fields. */
  saveTracker(input: TrackerInput, fields: FieldInput[] = []): Tracker {
    const stamp = this.hlc.now();
    const existing = input.id ? this.getTracker(input.id) : null;
    const id = existing?.id ?? input.id ?? uuidv7();
    const goal = input.goal_kind && input.goal_count && input.goal_period;
    const t: Tracker = {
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
      tile: input.tile === undefined ? (existing?.tile ?? null) : input.tile,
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
      this.upsert('tracker', t as unknown as Row);
      const current = this.listFields(id);
      const keep = new Set<string>();
      fields.forEach((f, i) => {
        if (!f.name.trim()) return;
        const prev = f.id ? current.find((c) => c.id === f.id) : undefined;
        const row: TrackerField = {
          id: prev?.id ?? f.id ?? uuidv7(),
          tracker_id: id,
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
          this.upsert('tracker_field', row as unknown as Row);
        }
      });
      for (const c of current) {
        if (!keep.has(c.id)) {
          this.upsert('tracker_field', this.stamp(c, { deleted_at: nowIso() }));
        }
      }
    });
    return t;
  }

  setArchived(id: string, archived: boolean): void {
    const t = this.getTracker(id);
    if (!t) return;
    this.upsert('tracker', this.stamp(t, { archived_at: archived ? nowIso() : null }));
  }

  /** Archives or unarchives several trackers in one transaction. */
  setArchivedMany(ids: string[], archived: boolean): void {
    this.tx(() => {
      for (const id of ids) this.setArchived(id, archived);
    });
  }

  /** Moves several trackers to the trash in one transaction (one commit instead of one per entry). */
  deleteTrackers(ids: string[]): void {
    this.tx(() => {
      for (const id of ids) this.deleteTracker(id);
    });
  }

  /** Brings several trackers back from the trash in one transaction. */
  restoreTrackers(ids: string[]): void {
    this.tx(() => {
      for (const id of ids) this.restoreTracker(id);
    });
  }

  /** Pins or unpins several trackers at once. Returns the ids that changed, to undo it. */
  setPinned(ids: string[], pinned: boolean): string[] {
    const changed: string[] = [];
    this.tx(() => {
      for (const id of ids) {
        const t = this.getTracker(id);
        if (!t || (t.pinned === 1) === pinned) continue;
        changed.push(id);
        this.upsert('tracker', this.stamp(t, { pinned: pinned ? 1 : null }));
      }
    });
    return changed;
  }

  /** Changes what the tile shows big (null: automatic), from the tile itself. */
  setDisplay(id: string, display: string | null): void {
    const t = this.getTracker(id);
    if (!t) return;
    const d = validDisplay(display);
    this.upsert('tracker', this.stamp(t, { ...displayFlags(d, t.display_mode), display: d }));
  }

  /** Adds and removes tags on several trackers at once. Returns what each changed tracker had before, to undo it. */
  setTags(ids: string[], change: { add?: string[]; remove?: string[] }): { id: string; tags: string[] }[] {
    const add = normalizeTags(change.add ?? []);
    const drop = new Set((change.remove ?? []).map((r) => r.trim().toLowerCase()));
    const before: { id: string; tags: string[] }[] = [];
    this.tx(() => {
      for (const id of ids) {
        const t = this.getTracker(id);
        if (!t) continue;
        const old = tagsOf(t);
        const next = normalizeTags([...old.filter((x) => !drop.has(x.toLowerCase())), ...add]);
        if (next.join('\u0000') === old.join('\u0000')) continue;
        before.push({ id, tags: old });
        this.upsert('tracker', this.stamp(t, tagColumns(next)));
      }
    });
    return before;
  }

  /** Puts back the tags returned by `setTags` (undo). */
  restoreTags(before: { id: string; tags: string[] }[]): void {
    this.tx(() => {
      for (const b of before) {
        const t = this.getTracker(b.id);
        if (t) this.upsert('tracker', this.stamp(t, tagColumns(b.tags)));
      }
    });
  }

  /** Renames a tag on every tracker that has it (renaming onto an existing tag merges them). Returns the trackers changed. */
  renameTag(from: string, to: string): number {
    const target = to.trim().slice(0, MAX_TAG_LENGTH);
    if (!target) return 0;
    return this.rewriteTag(from, (tags) =>
      normalizeTags(tags.map((x) => (x.toLowerCase() === from.trim().toLowerCase() ? target : x))),
    );
  }

  /** Removes a tag from every tracker that has it (the trackers themselves stay). Returns the trackers changed. */
  deleteTag(name: string): number {
    return this.rewriteTag(name, (tags) => tags.filter((x) => x.toLowerCase() !== name.trim().toLowerCase()));
  }

  private rewriteTag(name: string, fn: (tags: string[]) => string[]): number {
    const key = name.trim().toLowerCase();
    let n = 0;
    this.tx(() => {
      for (const t of this.listTrackers({ includeArchived: true })) {
        const tags = tagsOf(t);
        if (!tags.some((x) => x.toLowerCase() === key)) continue;
        this.upsert('tracker', this.stamp(t, tagColumns(fn(tags))));
        n++;
      }
    });
    return n;
  }

  /**
   * One tag per data source: every tracker holding entries from a source gets that source's tag,
   * next to the ones it has, so a tracker fed by Strava and Apple Health carries both. `tags` maps
   * a source to the tag's text. Returns the number of trackers that gained a tag.
   */
  tagSources(tags: Partial<Record<'health' | 'strava' | 'lichess', string>>): number {
    const gains = new Map<string, string[]>();
    for (const [source, tag] of Object.entries(tags)) {
      if (!tag) continue;
      const rows = this.sql.all<{ tracker_id: string }>(
        `SELECT DISTINCT e.tracker_id FROM event e JOIN tracker t ON t.id = e.tracker_id
         WHERE e.deleted_at IS NULL AND t.deleted_at IS NULL AND (e.source_kind = ? OR e.source_also LIKE ?)`,
        [source, `%"${source}"%`],
      );
      for (const { tracker_id: id } of rows) {
        const t = this.getTracker(id);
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
    const t = this.getTracker(id);
    if (!t || (t.manual !== 0) === manual) return;
    this.upsert('tracker', this.stamp(t, { manual: manual ? null : 0 }));
  }

  /** Soft deletion of the tracker and its events. */
  deleteTracker(id: string): void {
    const t = this.getTracker(id);
    if (!t) return;
    const at = nowIso();
    this.tx(() => {
      this.upsert('tracker', this.stamp(t, { deleted_at: at }));
      for (const f of this.listFields(id)) {
        this.upsert('tracker_field', this.stamp(f, { deleted_at: at }));
      }
      for (const e of this.sql.all<Row>('SELECT * FROM event WHERE tracker_id = ? AND deleted_at IS NULL', [id])) {
        this.upsert('event', this.stamp(e, { deleted_at: at }));
      }
    });
  }

  reorderTrackers(ids: string[]): void {
    this.tx(() => {
      ids.forEach((id, i) => {
        const t = this.getTracker(id);
        if (t && t.sort_order !== i) {
          this.upsert('tracker', this.stamp(t, { sort_order: i }));
        }
      });
    });
  }

  private nextSortOrder(): number {
    const [r] = this.sql.all<{ m: number | null }>('SELECT max(sort_order) AS m FROM tracker WHERE deleted_at IS NULL');
    return (r?.m ?? -1) + 1;
  }

  // ---------- events ----------

  /** Non-deleted events of a tracker, newest first. */
  listEvents(trackerId: string, opts: { limit?: number } = {}): LifeEvent[] {
    const rows = this.sql.all<Row>(
      `SELECT * FROM event WHERE tracker_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC${opts.limit ? ' LIMIT ' + Math.floor(opts.limit) : ''}`,
      [trackerId],
    );
    return this.fold(rows.map(toEvent));
  }

  /**
   * Entries that are the same fact as another one (`event.same_as`), as they read: the secondary
   * entries (live, in the tracker of a live primary) are left out and their measures complete the
   * primary one. The primary wins; a secondary only fills what it lacks, oldest secondary first. Only direct, flat links
   * count: if two devices link in opposite ways (a cycle or a chain), every entry of it stays visible.
   */
  private folding(): { hidden: Set<string>; extra: Map<string, Record<string, number>[]> } {
    const hidden = new Set<string>();
    const extra = new Map<string, Record<string, number>[]>();
    const rows = this.sql.all<Row>(
      `SELECT s.id, s.same_as AS root, s.measures FROM event s
       JOIN event r ON r.id = s.same_as AND r.deleted_at IS NULL AND r.same_as IS NULL AND r.tracker_id = s.tracker_id
       WHERE s.same_as IS NOT NULL AND s.deleted_at IS NULL ORDER BY s.occurred_at`,
    );
    for (const r of rows) {
      hidden.add(String(r.id));
      const list = extra.get(String(r.root)) ?? [];
      if (r.measures) list.push(JSON.parse(String(r.measures)));
      extra.set(String(r.root), list);
    }
    return { hidden, extra };
  }

  private fold(events: LifeEvent[]): LifeEvent[] {
    const { hidden, extra } = this.folding();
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
        .filter((e) => !keep || keep.has(e.tracker_id)),
    );
  }

  /**
   * Every non-deleted event of a tracker, in no particular order, with only what a tile reads:
   * no origin, and a note only on the entries a tile can show (planned, or a period still running).
   */
  private tileEventsOf(trackerId: string, nowIso: string): LifeEvent[] {
    const rows = this.sql
      .all<Row>(
        `SELECT id, tracker_id, occurred_at, tz_offset, measures, ended_at, created_at,
                CASE WHEN occurred_at > ? OR ended_at IS NULL THEN note END AS note
         FROM event WHERE tracker_id = ? AND deleted_at IS NULL`,
        [nowIso, trackerId],
      )
      .map(toEvent);
    return this.fold(rows);
  }

  /**
   * The home screen's tiles: one summary per tracker, computed here from its entries, one tracker
   * at a time, so the page never has to hold the entries themselves (see `summaryOf`).
   */
  summaries(now: number): TrackerView[] {
    const fields = new Map<string, TrackerField[]>();
    for (const f of this.listFields()) {
      const list = fields.get(f.tracker_id);
      if (list) list.push(f);
      else fields.set(f.tracker_id, [f]);
    }
    const tz = localOffset(new Date(now));
    const nowIso = new Date(now).toISOString();
    return this.listTrackers().map((tr) =>
      summaryOf(buildView(tr, fields.get(tr.id) ?? [], this.tileEventsOf(tr.id, nowIso), now, tz)),
    );
  }

  /**
   * One entry per tracker and origin (calendar, forge account, Apple Health type): enough to
   * name where a tracker's entries come from without reading them all.
   */
  originSamples(): { tracker_id: string; source: string }[] {
    return this.sql.all<{ tracker_id: string; source: string }>(
      `SELECT tracker_id, source FROM event WHERE deleted_at IS NULL AND source IS NOT NULL
       GROUP BY tracker_id, CASE WHEN json_valid(source)
         THEN COALESCE(json_extract(source, '$.forge'), json_extract(source, '$.feed'), json_extract(source, '$.cal'), json_extract(source, '$.health'), '')
         ELSE '' END`,
    );
  }

  /**
   * What the file imports brought (Apple Health, Strava export, GPX/TCX/FIT files): the number of
   * entries and the last time one was added, per kind. Computed in SQL, without reading the entries.
   */
  importSummary(): { kind: string; count: number; last: string | null; trackers: string[] }[] {
    // The sources that only exist as file imports; entries of one outing seen by two of them count for both.
    const kinds = Object.values(MANIFESTS)
      .filter((m) => m.kinds.length === 1 && m.kinds[0] === 'import')
      .map((m) => m.id)
      .sort();
    const rows: { kind: string; count: number; last: string | null; trackers: string[] }[] = [];
    for (const kind of kinds) {
      const where = `deleted_at IS NULL AND (source_kind = ? OR source_also LIKE ?)`;
      const args = [kind, `%"${kind}"%`];
      const [r] = this.sql.all<{ count: number; last: string | null }>(
        `SELECT COUNT(*) AS count, MAX(created_at) AS last FROM event WHERE ${where}`,
        args,
      );
      if (!r.count) continue;
      const trackers = this.sql
        .all<{ tracker_id: string }>(`SELECT DISTINCT tracker_id FROM event WHERE ${where}`, args)
        .map((x) => x.tracker_id);
      rows.push({ kind, count: r.count, last: r.last, trackers });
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
      tracker_id: input.tracker_id,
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

  /** Saves the demo trackers and their events in one go (see `demo.ts`). */
  loadDemo(demo: DemoTracker[]): Tracker[] {
    const saved: Tracker[] = [];
    this.tx(() => {
      for (const d of demo) {
        const tracker = this.saveTracker(d.tracker, d.fields);
        const fields = this.listFields(tracker.id);
        for (const e of d.events) {
          const measures = e.values ? Object.fromEntries(e.values.map((v, i) => [fields[i].id, v])) : null;
          this.saveEvent({
            tracker_id: tracker.id,
            occurred_at: e.occurred_at,
            ended_at: e.ended_at,
            note: e.note,
            measures,
          });
        }
        saved.push(tracker);
      }
    });
    return saved;
  }

  /**
   * Brings the events of a calendar file into a tracker (see `connectors/calendar/app/ics.ts`). The calendar owns
   * the date, the end (span trackers) and the note while nobody edited it; measures and a
   * note written in LifeLog stay. A cancelled future event goes to the trash, and an event
   * in the trash stays there. Events missing from the file are left alone: a file may hold
   * only part of a calendar.
   */
  importCalendar(trackerId: string, cal: string, items: CalendarItem[], now = Date.now()): CalendarImportSummary {
    const tracker = this.liveTracker(trackerId);
    const span = !!tracker.span;
    const sum: CalendarImportSummary = { added: 0, updated: 0, removed: 0, upcoming: 0, past: 0 };
    const seen = new Set<string>();
    this.tx(() => {
      for (const it of items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        const [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
        if (row && this.isPurged(row)) continue;
        const future = Date.parse(it.start) > now;
        if (it.cancelled) {
          if (row && !row.deleted_at && future) {
            this.upsert('event', this.stamp(row, { deleted_at: nowIso() }));
            sum.removed++;
          }
          continue;
        }
        if (future) sum.upcoming++;
        else sum.past++;
        const prev = readSource(row?.source as string | null);
        const source = JSON.stringify({
          feed: prev?.feed ?? null,
          cal,
          uid: it.uid,
          note: it.note,
        } satisfies EventSource);
        const ended = span ? it.end : null;
        if (!row) {
          this.upsert('event', {
            id: it.id,
            tracker_id: trackerId,
            occurred_at: it.start,
            tz_offset: it.tz_offset,
            measures: null,
            note: it.note,
            ended_at: ended,
            source,
            created_at: nowIso(),
            updated_at: this.hlc.now(),
            deleted_at: null,
            device_id: this.deviceId,
          });
          sum.added++;
          continue;
        }
        if (row.deleted_at) continue;
        const edited = row.note !== null && row.note !== (prev?.note ?? null);
        const next: Row = { ...row, occurred_at: it.start, tz_offset: it.tz_offset, source };
        if (span) next.ended_at = ended;
        if (!edited) next.note = it.note;
        const sameTime = (a: unknown, b: unknown) =>
          (a == null && b == null) || (a != null && b != null && Date.parse(String(a)) === Date.parse(String(b)));
        const same =
          sameTime(row.occurred_at, next.occurred_at) &&
          sameTime(row.ended_at, next.ended_at) &&
          row.tz_offset === next.tz_offset &&
          row.note === next.note &&
          JSON.stringify(readSource(row.source as string)) === JSON.stringify(readSource(source));
        if (!same) {
          this.upsert('event', this.stamp(next));
          sum.updated++;
        }
      }
    });
    return sum;
  }

  /**
   * Brings entries read from an Apple Health export into a tracker. An entry is recognised by
   * its id (derived from the sample, see `health/plan.ts`): importing the same file again adds
   * nothing, a newer export adds only what is new, and a sample the file now reads
   * differently updates its entry. Entries in the trash or erased for good stay out. With
   * `dryRun` nothing is written: the summary says what would happen.
   */
  importHealth(trackerId: string, items: HealthItem[], dryRun = false): HealthImportSummary {
    const tracker = this.liveTracker(trackerId);
    const sum: HealthImportSummary = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
    const seen = new Set<string>();
    // Samples already in this tracker, by origin, read once (a lookup per item would scan the
    // whole tracker each time: minutes for a big export).
    let byOrigin: Map<string, string> | null = null;
    const origins = () => {
      if (!byOrigin) {
        byOrigin = new Map();
        for (const r of this.sql.all<{ id: string; k: string; u: string }>(
          `SELECT id, json_extract(source, '$.health') AS k, json_extract(source, '$.uid') AS u FROM event WHERE tracker_id = ? AND source IS NOT NULL`,
          [trackerId],
        )) {
          if (r.k != null && r.u != null) byOrigin.set(`${r.k}\n${r.u}`, r.id);
        }
      }
      return byOrigin;
    };
    this.tx(() => {
      for (const it of items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        let [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
        // An entry moved here by a merge keeps its old id: recognise it by the sample it comes from.
        if (!row) {
          const movedId = origins().get(`${it.key}\n${it.uid}`);
          if (movedId) [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [movedId]);
        }
        const source = JSON.stringify({ health: it.key, uid: it.uid, h: it.hash });
        const measures = it.measures ? JSON.stringify(it.measures) : null;
        if (!row) {
          if (this.sql.all('SELECT 1 FROM purge WHERE id = ?', [it.id]).length) {
            sum.skipped++;
            continue;
          }
          sum.added++;
          if (!dryRun) {
            this.upsert('event', {
              id: it.id,
              tracker_id: trackerId,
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
          sum.skipped++;
          continue;
        }
        if (readHealthSource(row.source as string | null)?.h === it.hash) {
          sum.unchanged++;
          continue;
        }
        sum.updated++;
        if (!dryRun) {
          this.upsert('event', {
            ...row,
            occurred_at: it.start,
            tz_offset: it.tz_offset,
            measures,
            ended_at: it.end,
            source,
            updated_at: this.hlc.now(),
            device_id: this.deviceId,
          });
        }
      }
    });
    return sum;
  }

  /**
   * Brings entries made from GPX / TCX / FIT files into a tracker. An entry is recognised by its id
   * (from the file's content), so importing a file again adds nothing. Each item says what
   * happened to it, so the caller can attach the file to the entries that exist.
   */
  importTraces(
    trackerId: string,
    items: TraceItem[],
    dryRun = false,
  ): { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] {
    const tracker = this.liveTracker(trackerId);
    const out: { id: string; status: 'added' | 'updated' | 'unchanged' | 'skipped' }[] = [];
    this.tx(() => {
      for (const it of items) {
        const [row] = this.sql.all<Row>('SELECT * FROM event WHERE id = ?', [it.id]);
        const source = JSON.stringify({ trace: it.trace, uid: it.uid, h: it.hash });
        const measures = it.measures ? JSON.stringify(it.measures) : null;
        if (!row) {
          if (this.sql.all('SELECT 1 FROM purge WHERE id = ?', [it.id]).length) {
            out.push({ id: it.id, status: 'skipped' });
            continue;
          }
          out.push({ id: it.id, status: 'added' });
          if (!dryRun) {
            this.upsert('event', {
              id: it.id,
              tracker_id: trackerId,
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

  /**
   * Brings Lichess games or puzzles into a tracker, `items` already mapped to the tracker's fields
   * (`measures`) with their note. Only adds: an entry already there (also in the trash, or erased for
   * good) stays as it is, so reading the same history again changes nothing.
   */
  importLichess(
    trackerId: string,
    items: (Pick<LichessItem, 'id' | 'lichess' | 'uid' | 'user' | 'start' | 'tz_offset'> & {
      measures: Record<string, number> | null;
      note: string | null;
    })[],
  ): { added: number; unchanged: number; skipped: number } {
    this.liveTracker(trackerId);
    const out = { added: 0, unchanged: 0, skipped: 0 };
    this.tx(() => {
      for (const it of items) {
        const [row] = this.sql.all<Row>('SELECT deleted_at FROM event WHERE id = ?', [it.id]);
        if (row) {
          out[row.deleted_at ? 'skipped' : 'unchanged']++;
          continue;
        }
        if (this.sql.all('SELECT 1 FROM purge WHERE id = ?', [it.id]).length) {
          out.skipped++;
          continue;
        }
        out.added++;
        this.upsert('event', {
          id: it.id,
          tracker_id: trackerId,
          occurred_at: it.start,
          tz_offset: it.tz_offset,
          measures: it.measures ? JSON.stringify(it.measures) : null,
          note: it.note,
          ended_at: null,
          source: JSON.stringify({ lichess: it.lichess, uid: it.uid, user: it.user }),
          created_at: nowIso(),
          updated_at: this.hlc.now(),
          deleted_at: null,
          device_id: this.deviceId,
        });
      }
    });
    return out;
  }

  // ---------- merging trackers ----------

  private liveEvents(trackerId: string): Row[] {
    return this.sql.all<Row>('SELECT * FROM event WHERE tracker_id = ? AND deleted_at IS NULL', [trackerId]);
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
      return { id, name: this.getTracker(id)?.name ?? '', entries: rows.length, duplicates };
    });
  }

  /**
   * Makes `targetId` hold the entries of the other trackers, which go to the trash (and come back
   * with `undoMerge`). Values follow `sources[].fields`; an entry the target already has at the same
   * moment stays behind, in the source's trash. Import rules that fed a source feed the target from
   * now on, so the next import lands there.
   */
  mergeTrackers(targetId: string, sources: MergeSource[]): MergeResult {
    const target = this.liveTracker(targetId);
    const ids = sources.map((s) => s.id).filter((id) => id !== targetId);
    const undoEvents: Row[] = [];
    const addedFields: string[] = [];
    let moved = 0;
    let duplicates = 0;
    const rulesBefore = this.getMeta('health.rules');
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
              tracker_id: targetId,
              name: f.name,
              unit: f.unit,
              sort_order: order,
              created_at: nowIso(),
              updated_at: this.hlc.now(),
              deleted_at: null,
              device_id: this.deviceId,
            };
            this.upsert('tracker_field', nf as unknown as Row);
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
          this.upsert('event', this.stamp(e, { tracker_id: targetId, measures: next ? JSON.stringify(next) : null }));
          moved++;
        }
      }
      this.rewriteHealthRules(targetId, mapping);
      this.deleteTrackers(ids);
    });
    return {
      moved,
      duplicates,
      undo: { target: targetId, sources: ids, events: undoEvents, addedFields, rules: rulesBefore },
    };
  }

  /** Apple Health rules that pointed at a merged tracker now point at the target. */
  private rewriteHealthRules(targetId: string, mapping: Map<string, Record<string, string | null>>): void {
    const raw = this.getMeta('health.rules');
    if (!raw) return;
    let rules: Record<string, { tracker: string | null; fields?: Record<string, string | null> }>;
    try {
      rules = JSON.parse(raw);
    } catch {
      return;
    }
    let changed = false;
    for (const r of Object.values(rules)) {
      const dest = r.tracker ? mapping.get(r.tracker) : undefined;
      if (!dest || !r.tracker) continue;
      r.tracker = targetId;
      r.fields = Object.fromEntries(
        Object.entries(r.fields ?? {}).map(([slot, fid]) => [slot, fid ? (dest[fid] ?? null) : null]),
      );
      changed = true;
    }
    if (changed) this.setMeta('health.rules', JSON.stringify(rules));
  }

  /** Puts the entries, the trackers and the import rules back as they were before the merge. */
  undoMerge(undo: MergeResult['undo']): void {
    this.tx(() => {
      for (const e of undo.events as Row[]) {
        this.upsert('event', this.stamp(e));
      }
      for (const id of undo.addedFields) {
        const [f] = this.sql.all<Row>('SELECT * FROM tracker_field WHERE id = ?', [id]);
        if (f) this.upsert('tracker_field', this.stamp(f, { deleted_at: nowIso() }));
      }
      this.restoreTrackers(undo.sources);
      if (undo.rules !== null) this.setMeta('health.rules', undo.rules);
    });
  }

  /** Trash: deleted trackers, newest first. */
  listDeletedTrackers(): (Tracker & { event_count: number })[] {
    return this.sql.all<Tracker & { event_count: number }>(
      `SELECT t.*, (SELECT COUNT(*) FROM event e WHERE e.tracker_id = t.id AND e.deleted_at = t.deleted_at) AS event_count
       FROM tracker t WHERE t.deleted_at IS NOT NULL AND t.name <> ? ORDER BY t.deleted_at DESC`,
      [LEGACY_PURGED_NAME],
    );
  }

  /** Trash: events deleted one by one (their tracker still exists). */
  listDeletedEvents(): DeletedEvent[] {
    return this.sql
      .all<Row>(
        `SELECT e.*, t.name AS tracker_name, t.icon AS tracker_icon FROM event e JOIN tracker t ON t.id = e.tracker_id
         WHERE e.deleted_at IS NOT NULL AND t.deleted_at IS NULL ORDER BY e.deleted_at DESC, e.updated_at DESC`,
      )
      .map((r) => toEvent(r) as DeletedEvent);
  }

  /**
   * Physically erases a row (and, for a tracker, its fields and events).
   * Only its id is recorded in `purge`, to propagate the erasure.
   */
  private erase(tbl: (typeof PURGE_TABLES)[number], id: string): void {
    this.tx(() => {
      this.sql.run(
        'INSERT INTO purge (id, tbl, updated_at, device_id) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
        [id, tbl, this.hlc.now(), this.deviceId],
      );
      this.applyPurge(tbl, id);
    });
  }

  private applyPurge(tbl: string, id: string): void {
    if (tbl === 'tracker') {
      this.sql.run('DELETE FROM event WHERE tracker_id = ?', [id]);
      this.sql.run('DELETE FROM tracker_field WHERE tracker_id = ?', [id]);
      this.sql.run('DELETE FROM tracker WHERE id = ?', [id]);
    } else if (tbl === 'tracker_field' || tbl === 'event' || tbl === 'attachment') {
      this.sql.run(`DELETE FROM ${tbl} WHERE id = ?`, [id]);
    }
  }

  /** Permanently deletes a tracker from the trash, with its fields and events. */
  purgeTracker(id: string): void {
    const [t] = this.sql.all<Row>('SELECT id FROM tracker WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (t) this.erase('tracker', id);
  }

  /** Permanently deletes an event from the trash. */
  purgeEvent(id: string): void {
    const [e] = this.sql.all<Row>('SELECT id FROM event WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (e) this.erase('event', id);
  }

  /**
   * Permanently deletes what has stayed in the trash for more than `days` days:
   * trackers, events and measure fields removed from a tracker.
   */
  purgeExpiredTrash(days = TRASH_DAYS, now = Date.now()): number {
    return this.purgeTrash(new Date(now - days * 86_400_000).toISOString());
  }

  /**
   * Empties the trash at once: everything deleted is erased for good.
   * With `trackerId`, only that tracker's trash (its events and removed fields).
   */
  emptyTrash(trackerId?: string): number {
    return this.purgeTrash(null, trackerId);
  }

  /** Erases what has been in the trash since before `limit` (everything, if `limit` is null). */
  private purgeTrash(limit: string | null, trackerId?: string): number {
    const before = (limit === null ? '' : ' AND deleted_at < ?') + (trackerId ? ' AND tracker_id = ?' : '');
    const args = [...(limit === null ? [] : [limit]), ...(trackerId ? [trackerId] : [])];
    let n = 0;
    this.tx(() => {
      const trackers = trackerId
        ? []
        : this.sql.all<{ id: string }>(`SELECT id FROM tracker WHERE (deleted_at IS NOT NULL${before}) OR name = ?`, [
            ...args,
            LEGACY_PURGED_NAME,
          ]);
      for (const { id } of trackers) this.erase('tracker', id);
      for (const tbl of ['event', 'tracker_field'] as const) {
        const rows = this.sql.all<{ id: string }>(`SELECT id FROM ${tbl} WHERE deleted_at IS NOT NULL${before}`, args);
        for (const { id } of rows) this.erase(tbl, id);
        n += rows.length;
      }
      n += trackers.length;
    });
    return n;
  }

  /**
   * Restores a deleted tracker, with the fields and events deleted at the same time
   * (same deleted_at). Events deleted one by one earlier stay deleted.
   * The rows get a new timestamp: the restore wins the merge and syncs.
   */
  restoreTracker(id: string): void {
    const [t] = this.sql.all<Row>('SELECT * FROM tracker WHERE id = ? AND deleted_at IS NOT NULL', [id]);
    if (!t) return;
    const at = t.deleted_at;
    this.tx(() => {
      this.upsert('tracker', this.stamp(t, { deleted_at: null }));
      for (const table of ['tracker_field', 'event'] as const) {
        for (const r of this.sql.all<Row>(`SELECT * FROM ${table} WHERE tracker_id = ? AND deleted_at = ?`, [id, at])) {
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

  /** Restores a deleted event (if its tracker is not itself in the trash). */
  restoreEvent(id: string): void {
    const [r] = this.sql.all<Row>(
      `SELECT e.* FROM event e JOIN tracker t ON t.id = e.tracker_id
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
   * the same tracker. Trees stay flat: whatever pointed at `otherId` now points at the primary.
   */
  linkEvents(primaryId: string, otherId: string): void {
    const root = this.primaryOf(primaryId);
    if (root === otherId) throw new Error('An entry cannot be the same fact as itself');
    const [p] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [root]);
    const [o] = this.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [otherId]);
    if (!p || !o) throw new Error('Entry not found');
    if (p.tracker_id !== o.tracker_id) throw new Error('Both entries must be in the same counter');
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

  /** Live entries of the same tracker close in time to `id` that could be the same fact. */
  linkCandidates(id: string, withinMs = 6 * 3600_000): LifeEvent[] {
    const e = this.getEvent(id);
    if (!e || e.deleted_at || e.same_as) return [];
    const at = Date.parse(e.occurred_at);
    const from = new Date(at - withinMs).toISOString();
    const to = new Date(at + withinMs).toISOString();
    return this.sql
      .all<Row>(
        `SELECT * FROM event WHERE tracker_id = ? AND id <> ? AND deleted_at IS NULL AND same_as IS NULL
         AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at`,
        [e.tracker_id, id, from, to],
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

  /**
   * Merges rows that came from elsewhere (file, server).
   * Rule: an incoming row replaces the local one if its updated_at is greater.
   * Idempotent and commutative.
   */
  merge(changes: Partial<ChangeSet>): MergeSummary {
    const summary: MergeSummary = { inserted: 0, updated: 0, ignored: 0, stillDeleted: 0, byTable: {} };
    this.tx(() => {
      // Erasures first: an erased row never comes back, even a newer one.
      const p = { inserted: 0, updated: 0, ignored: 0 };
      for (const raw of changes.purge ?? []) {
        const row = sanitizePurge(raw);
        const [known] = row ? this.sql.all<Row>('SELECT id FROM purge WHERE id = ?', [row.id]) : [];
        if (!row || known) {
          p.ignored++;
          continue;
        }
        this.sql.run(
          `INSERT INTO purge (${PURGE_COLUMNS.join(', ')}) VALUES (${PURGE_COLUMNS.map(() => '?').join(', ')})`,
          PURGE_COLUMNS.map((c) => row[c]),
        );
        this.applyPurge(String(row.tbl), String(row.id));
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
            continue;
          }
          const [cur] = this.sql.all<{ updated_at: string; deleted_at: string | null; name?: string }>(
            `SELECT * FROM ${t} WHERE id = ?`,
            [row.id],
          );
          if (cur && cur.updated_at >= String(row.updated_at)) {
            s.ignored++;
            if (t === 'tracker' && cur.deleted_at && !row.deleted_at) summary.stillDeleted++;
            continue;
          }
          try {
            this.upsert(t, row);
          } catch {
            s.ignored++;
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
      if (!row || this.isPurged({ id: row.id, tracker_id: row.event_id })) {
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
           .filter((c) => c !== 'id')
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

  /** Has the row, or its tracker, been erased permanently? */
  private isPurged(row: Row): boolean {
    const ids = [row.id, row.tracker_id].filter((v): v is string => typeof v === 'string');
    return this.sql.all(`SELECT 1 FROM purge WHERE id IN (${ids.map(() => '?').join(', ')})`, ids).length > 0;
  }

  private upsert(table: SyncTable, row: Row): void {
    const cols = COLUMNS[table];
    const set = cols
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
  private tx(fn: () => void): void {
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
      tracker: live(all.tracker, 'id'),
      tracker_field: live(all.tracker_field, 'tracker_id'),
      event: live(all.event, 'tracker_id'),
    };
  }

  exportJson(only?: string[]): JsonExport {
    const s = this.snapshot(only);
    return {
      format: 'lifelog',
      schema_version: SCHEMA_VERSION,
      exported_at: nowIso(),
      trackers: s.tracker,
      tracker_fields: s.tracker_field,
      events: s.event.map((e) => ({ ...e, measures: e.measures ? JSON.parse(String(e.measures)) : null })),
    };
  }

  /** Fills an empty database (export file) with the data, or only with the given trackers' (live rows). */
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
    // A source's name belongs to the whole account, not to some trackers: a partial export leaves it out.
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
  if (!tables.has('tracker') || !tables.has('event')) throw new Error("Ce fichier n'est pas un export LifeLog.");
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

/** Reads a JSON export. */
export function readJsonExport(data: unknown): ChangeSet {
  const d = data as Partial<JsonExport>;
  if (!d || d.format !== 'lifelog') throw new Error("Ce fichier n'est pas un export LifeLog.");
  if ((d.schema_version ?? 0) > SCHEMA_VERSION)
    throw new Error("Ce fichier vient d'une version plus récente de LifeLog.");
  return {
    tracker: d.trackers ?? [],
    tracker_field: d.tracker_fields ?? [],
    event: (d.events ?? []).map((e) => ({ ...e, measures: e.measures ? JSON.stringify(e.measures) : null })) as Row[],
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
  const { id, tbl, updated_at, device_id } = raw;
  if (typeof id !== 'string' || !id || typeof updated_at !== 'string' || !updated_at || typeof device_id !== 'string')
    return null;
  if (!PURGE_TABLES.includes(tbl as (typeof PURGE_TABLES)[number])) return null;
  return { id, tbl, updated_at, device_id };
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
  if (table === 'tracker' && row.sort_order === null) row.sort_order = 0;
  if (table === 'tracker' && row.achievements !== null && row.achievements !== 0 && row.achievements !== 1)
    row.achievements = null;
  if (table === 'tracker' && row.tile !== null && !(TILE_SIZES as readonly unknown[]).includes(row.tile))
    row.tile = null;
  if (table === 'tracker' && row.span !== null && row.span !== 0 && row.span !== 1) row.span = null;
  if (
    table === 'event' &&
    row.ended_at !== null &&
    (typeof row.ended_at !== 'string' || Number.isNaN(Date.parse(row.ended_at)))
  )
    row.ended_at = null;
  if (table === 'tracker' && row.show_next !== null && row.show_next !== 0 && row.show_next !== 1) row.show_next = null;
  if (table === 'tracker') row.display = validDisplay(row.display);
  if (table === 'tracker' && row.grp !== null && (typeof row.grp !== 'string' || !row.grp.trim())) row.grp = null;
  if (table === 'tracker' && row.tags !== null && (typeof row.tags !== 'string' || !isTagList(row.tags)))
    row.tags = null;
  if (table === 'tracker' && row.pinned !== null && row.pinned !== 1) row.pinned = null;
  if (table === 'tracker' && row.hide_log !== null && row.hide_log !== 1) row.hide_log = null;
  if (table === 'tracker' && row.manual !== null && row.manual !== 0 && row.manual !== 1) row.manual = null;
  if (table === 'tracker_field' && row.sort_order === null) row.sort_order = 0;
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
