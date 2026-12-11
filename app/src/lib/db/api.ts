import { SqliteSql, type Sql } from './sql';
import { Attachments, type Attachment } from './attachments';
import { MemoryBlobs, type BlobStore } from './blobs';
import { Store, readJsonExport, readSqliteExport } from './store';
import { toCsv } from '../io/csv';
import type { ChangeSet, EventInput, FieldInput, TrackerInput } from '../types';
import type { HealthItem } from '@connectors/health/app/plan';
import type { TraceItem } from '../io/trace-import';
import type { CalendarItem } from '@connectors/calendar/app/ics';
import type { DemoTracker } from '../demo';
import type { MergeSource, MergeUndo } from '../domain/merge';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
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
    listTrackers: (includeArchived = false) => store.listTrackers({ includeArchived }),
    getTracker: (id: string) => store.getTracker(id),
    listFields: (trackerId?: string) => store.listFields(trackerId),
    saveTracker: (input: TrackerInput, fields: FieldInput[]) => store.saveTracker(input, fields),
    setArchived: (id: string, archived: boolean) => store.setArchived(id, archived),
    setArchivedMany: (ids: string[], archived: boolean) => store.setArchivedMany(ids, archived),
    deleteTrackers: (ids: string[]) => store.deleteTrackers(ids),
    restoreTrackers: (ids: string[]) => store.restoreTrackers(ids),
    setDisplay: (id: string, display: string | null) => store.setDisplay(id, display),
    setPinned: (ids: string[], pinned: boolean) => store.setPinned(ids, pinned),
    tagSources: (tags: Parameters<Store['tagSources']>[0]) => store.tagSources(tags),
    setTags: (ids: string[], change: { add?: string[]; remove?: string[] }) => store.setTags(ids, change),
    restoreTags: (before: { id: string; tags: string[] }[]) => store.restoreTags(before),
    renameTag: (from: string, to: string) => store.renameTag(from, to),
    deleteTag: (name: string) => store.deleteTag(name),
    previewMerge: (target: string, sources: string[]) => store.previewMerge(target, sources),
    mergeTrackers: (target: string, sources: MergeSource[]) => store.mergeTrackers(target, sources),
    undoMerge: (undo: MergeUndo) => store.undoMerge(undo),
    setManual: (id: string, manual: boolean) => store.setManual(id, manual),
    deleteTracker: (id: string) => store.deleteTracker(id),
    listDeletedTrackers: () => store.listDeletedTrackers(),
    restoreTracker: (id: string) => store.restoreTracker(id),
    purgeTracker: (id: string) => erasing(() => store.purgeTracker(id)),
    reorderTrackers: (ids: string[]) => store.reorderTrackers(ids),
    listEvents: (trackerId: string, limit?: number) => store.listEvents(trackerId, { limit }),
    listAllEvents: () => store.listAllEvents(),
    summaries: (now: number) => store.summaries(now),
    originSamples: () => store.originSamples(),
    importSummary: () => store.importSummary(),
    sourceLooks: () => store.sourceLooks(),
    setSourceLook: (id: string, name: string | null, icon: string | null) => store.setSourceLook(id, name, icon),
    listEventsPage: (cursor: number, limit: number) => store.listEventsPage(cursor, limit),
    saveEvent: (input: EventInput) => store.saveEvent(input),
    deleteEvent: (id: string) => store.deleteEvent(id),
    linkEvents: (primary: string, other: string) => store.linkEvents(primary, other),
    unlinkEvent: (id: string) => store.unlinkEvent(id),
    linkedEvents: (id: string) => store.linkedEvents(id),
    linkCandidates: (id: string) => store.linkCandidates(id),
    loadDemo: (demo: DemoTracker[]) => store.loadDemo(demo),
    importCalendar: (trackerId: string, cal: string, items: CalendarItem[]) =>
      store.importCalendar(trackerId, cal, items),
    importTraces: (trackerId: string, items: TraceItem[], dryRun?: boolean) =>
      store.importTraces(trackerId, items, dryRun),
    importLichess: (trackerId: string, items: Parameters<Store['importLichess']>[1]) =>
      store.importLichess(trackerId, items),
    importHealth: (trackerId: string, items: HealthItem[], dryRun?: boolean) =>
      store.importHealth(trackerId, items, dryRun),
    listDeletedEvents: () => store.listDeletedEvents(),
    restoreEvent: (id: string) => store.restoreEvent(id),
    purgeEvent: (id: string) => erasing(() => store.purgeEvent(id)),
    emptyTrash: (trackerId?: string) => erasing(() => store.emptyTrash(trackerId)),
    getMeta: (key: string) => store.getMeta(key),
    setMeta: (key: string, value: string) => store.setMeta(key, value),

    // Attached files
    listAttachments: (eventId: string) => attachments.list(eventId),
    attachmentCounts: (eventIds: string[]) => attachments.counts(eventIds),
    addAttachment: (eventId: string, file: { name: string; mime: string; bytes: Uint8Array; thumb?: string | null }) =>
      attachments.add(eventId, file),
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
        store.listTrackers({ includeArchived: true }).filter((tr) => !only || only.includes(tr.id)),
        store.listFields(),
        store.listAllEvents(only),
      ),

    /** Imports a file (SQLite or JSON) by merging. */
    importFile: (bytes: Uint8Array) => {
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
          throw new Error('Format de fichier non reconnu : choisis un export LifeLog (.lifelog.sqlite ou .json).');
        }
        changes = readJsonExport(data);
      }
      return erasing(() => store.merge(changes));
    },

    // Synchronization
    changesSince: (hlc: string) => store.changesSince(hlc),
    maxHlc: () => store.maxHlc(),
    merge: (changes: ChangeSet) => erasing(() => store.merge(changes)),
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
