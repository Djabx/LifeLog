import { moveLateEvents } from './tile-merge';
import { forgetLinks, pendingLinks } from './pending-links';
import { coded } from '../errors';
import { SqliteSql, type Sql } from './sql';
import { Attachments, type Attachment } from './attachments';
import { MemoryBlobs, type BlobStore } from './blobs';
import { RouteMap, type CellBox, type RouteFilter } from './route-map';
import type { Line } from '../io/route-cells';
import { Store, readJsonExport, readSqliteExport } from './store';
import { toCsv } from '../io/csv';
import type { ChangeSet, EventInput, FieldInput, Tile, TileField, TileInput } from '../types';
import type { TraceItem } from '../io/trace-import';
import type { DemoTile } from '../demo';
import type { MergeSource, MergeUndo } from '../domain/merge';

type Sqlite3 = any;

export interface SyncState {
  cursor: number;
  pushedHlc: string;
  lastSyncAt: string | null;
  userId: string | null;
}

/** API exposed by the database worker (called over RPC from the UI). */
export interface StorageProblem {
  issue: 'locked' | 'unsupported' | 'error';
  detail: string;
}

export function createApi(
  sqlite3: Sqlite3,
  sql: Sql,
  persistent: boolean,
  problem: StorageProblem | null = null,
  blobs: BlobStore = new MemoryBlobs(),
) {
  const store = new Store(sql);
  const attachments = new Attachments(sql, blobs, () => ({ updated_at: store.hlc.now(), device_id: store.deviceId }));
  const routes = new RouteMap(sql);
  store.purgeExpiredTrash();
  void attachments.sweep(true).catch((e) => console.warn('[LifeLog] Attachment sweep failed.', e));
  /** Runs a change that can erase entries, then drops the files of the entries that are gone. */
  const erasing = async <T>(change: () => T): Promise<T> => {
    const before = attachments.shas();
    const r = change();
    await attachments.sweep();
    // Rows erased by a purge (here or from another device) take their content with them.
    await attachments.dropUnused(before);
    return r;
  };
  return {
    info: () => ({ deviceId: store.deviceId, persistent, problem }),
    listTiles: (includeArchived = false) => store.listTiles({ includeArchived }),
    getTile: (id: string) => store.getTile(id),
    listFields: (tileId?: string) => store.listFields(tileId),
    saveTile: (input: TileInput, fields: FieldInput[]) => store.saveTile(input, fields),
    setArchived: (id: string, archived: boolean) => store.setArchived(id, archived),
    setArchivedMany: (ids: string[], archived: boolean) => store.setArchivedMany(ids, archived),
    deleteTiles: (ids: string[]) => store.deleteTiles(ids),
    restoreTiles: (ids: string[]) => store.restoreTiles(ids),
    setDisplay: (id: string, display: string | null) => store.setDisplay(id, display),
    setPinned: (ids: string[], pinned: boolean) => store.setPinned(ids, pinned),
    tagSources: (tags: Parameters<Store['tagSources']>[0]) => store.tagSources(tags),
    setTags: (ids: string[], change: { add?: string[]; remove?: string[] }) => store.setTags(ids, change),
    restoreTags: (before: { id: string; tags: string[] }[]) => store.restoreTags(before),
    renameTag: (from: string, to: string) => store.renameTag(from, to),
    deleteTag: (name: string) => store.deleteTag(name),
    previewMerge: (target: string, sources: string[]) => store.previewMerge(target, sources),
    mergeTiles: (target: string, sources: MergeSource[]) => store.mergeTiles(target, sources),
    undoMerge: (undo: MergeUndo) => store.undoMerge(undo),
    moveLateEvents: () => moveLateEvents(store),
    pendingLinks: () => pendingLinks(store),
    forgetLinks: (id: string) => forgetLinks(store, id),
    setManual: (id: string, manual: boolean) => store.setManual(id, manual),
    deleteTile: (id: string) => store.deleteTile(id),
    listDeletedTiles: () => store.listDeletedTiles(),
    restoreTile: (id: string) => store.restoreTile(id),
    purgeTile: (id: string) => erasing(() => store.purgeTile(id)),
    reorderTiles: (ids: string[]) => store.reorderTiles(ids),
    listEvents: (tileId: string, limit?: number) => store.listEvents(tileId, { limit }),
    listAllEvents: () => store.listAllEvents(),
    summaries: (now: number) => store.summaries(now),
    overview: (period: Parameters<Store['overview']>[0], key: string | null, now: number) =>
      store.overview(period, key, now),
    tileDetail: (id: string, now: number, hide?: string[]) => store.tileDetail(id, now, hide),
    /** What the reading page of an entry shows: the entry, its neighbours, its files and its route. */
    readEvent: (tileId: string, id: string, now: number, hide?: string[]) => {
      const around = store.journalAround(tileId, id, now, hide);
      if (!around) return null;
      const trace = attachments.traces([id])[id] ?? null;
      return { ...around, trace, files: attachments.list(id).filter((f) => f.id !== trace?.id) };
    },
    pastEvents: (id: string, now: number, limit: number, hide?: string[]) => store.pastEvents(id, now, limit, hide),
    dayEvents: (id: string, day: string, hide?: string[]) => store.dayEvents(id, day, hide),
    previewView: (draft: Tile, fields: TileField[], id: string | null, now: number) =>
      store.previewView(draft, fields, id, now),
    broughtIn: (id: string) => store.broughtIn(id),
    originSamples: () => store.originSamples(),
    searchEvents: (query: string, limit: number) => store.searchEvents(query, limit),
    importSummary: () => store.importSummary(),
    tagRows: () => store.tagRows(),
    createTag: (name: string) => store.createTag(name),
    setTagOrder: (names: string[]) => store.setTagOrder(names),
    sourceLooks: () => store.sourceLooks(),
    setSourceLook: (id: string, name: string | null, icon: string | null) => store.setSourceLook(id, name, icon),
    listEventsPage: (cursor: number, limit: number) => store.listEventsPage(cursor, limit),
    saveEvent: (input: EventInput) => store.saveEvent(input),
    deleteEvent: (id: string) => store.deleteEvent(id),
    linkEvents: (primary: string, other: string) => store.linkEvents(primary, other),
    unlinkEvent: (id: string) => store.unlinkEvent(id),
    linkedEvents: (id: string) => store.linkedEvents(id),
    linkCandidates: (id: string) => store.linkCandidates(id),
    loadDemo: (demo: DemoTile[]) => store.loadDemo(demo),
    importFrom: (connector: string, ...args: unknown[]) => store.importFrom(connector, ...args),
    importTraces: (tileId: string, items: TraceItem[], dryRun?: boolean) => store.importTraces(tileId, items, dryRun),
    listDeletedEvents: () => store.listDeletedEvents(),
    restoreEvent: (id: string) => store.restoreEvent(id),
    purgeEvent: (id: string) => erasing(() => store.purgeEvent(id)),
    emptyTrash: (tileId?: string) => erasing(() => store.emptyTrash(tileId)),
    getMeta: (key: string) => store.getMeta(key),
    setMeta: (key: string, value: string) => store.setMeta(key, value),

    // Attached files
    listAttachments: (eventId: string) => attachments.list(eventId),
    attachmentCounts: (eventIds: string[]) => attachments.counts(eventIds),
    addAttachment: (eventId: string, file: { name: string; mime: string; bytes: Uint8Array; thumb?: string | null }) =>
      attachments.add(eventId, file),
    attachmentTraces: (eventIds: string[]) => attachments.traces(eventIds),
    // The map of every route
    hasRoutes: () => routes.any(),
    routesToRead: () => routes.todo(),
    addRoute: (sha: string, lines: Line[], distance: number | null, duration: number | null) =>
      routes.add(sha, lines, distance, duration),
    routeSummary: (filter: RouteFilter) => routes.summary(filter),
    routePlaces: (filter: RouteFilter) => routes.places(filter),
    routeHeat: (filter: RouteFilter, box: CellBox, coarse: number) => routes.heat(filter, box, coarse),
    routesHere: (filter: RouteFilter, box: CellBox, limit?: number) => routes.here(filter, box, limit),
    readAttachment: (id: string) => attachments.read(id),
    removeAttachment: (id: string) => attachments.remove(id),
    allAttachments: (only?: string[]) => attachments.all(only),
    restoreAttachment: (row: Attachment, bytes: Uint8Array) => attachments.restore(row, bytes),
    pendingUploads: () => attachments.pendingUploads(),
    markUploaded: (sha: string) => attachments.markUploaded(sha),
    readBlob: (sha: string) => attachments.readBlob(sha),
    attachmentUsage: () => ({ used: attachments.used(), cap: attachments.cap() }),
    setAttachmentCap: (bytes: number) => attachments.setCap(bytes),

    exportSqlite: (only?: string[]): Uint8Array => {
      const file = SqliteSql.memory(sqlite3);
      try {
        store.writeExport(file, only);
        return file.serialize();
      } finally {
        file.close();
      }
    },
    exportJson: (only?: string[]) => store.exportJson(only),
    exportCsv: (only?: string[]) =>
      toCsv(
        store.listTiles({ includeArchived: true }).filter((tr) => !only || only.includes(tr.id)),
        store.listFields(),
        store.listAllEvents(only),
      ),

    /** Imports a file (SQLite or JSON) by merging. */
    importFile: async (bytes: Uint8Array) => {
      const isSqlite = new TextDecoder().decode(bytes.slice(0, 15)) === 'SQLite format 3';
      let changes: ChangeSet;
      if (isSqlite) {
        const src = SqliteSql.fromBytes(sqlite3, new Uint8Array(bytes));
        try {
          changes = readSqliteExport(src);
        } finally {
          src.close();
        }
      } else {
        let data: unknown;
        try {
          data = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          throw coded('err.unknown_format');
        }
        changes = readJsonExport(data);
      }
      const summary = await erasing(() => store.merge(changes));
      const erased = store.erasedIn(changes);
      return erased.length ? { ...summary, erased } : summary;
    },

    /** Lifts the erasure of these ids (what an import was refused for), so that the file can be imported again. */
    liftErasures: (ids: string[]) => erasing(() => store.liftErasures(ids)),

    // Synchronization
    changesSince: (hlc: string) => store.changesSince(hlc),
    changesPage: (hlc: string, limit: number) => store.changesPage(hlc, limit),
    maxHlc: () => store.maxHlc(),
    merge: (changes: ChangeSet, fill?: string[]) => erasing(() => store.merge(changes, { fill })),
    /** Columns added locally that the next sync fills from the server first (ADR 0001). */
    refill: () => store.refill(),
    setRefill: (cols: string[]) => store.setRefill(cols),
    getSyncState: () => {
      const raw = store.getMeta('sync_state');
      return raw
        ? (JSON.parse(raw) as SyncState)
        : ({ cursor: 0, pushedHlc: '', lastSyncAt: null, userId: null } as SyncState);
    },
    setSyncState: (s: SyncState) => store.setMeta('sync_state', JSON.stringify(s)),
  };
}

export type Api = ReturnType<typeof createApi>;
