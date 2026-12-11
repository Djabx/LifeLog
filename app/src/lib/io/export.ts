import { db } from '../db/client';
import type { Key } from '../i18n/fr';
import { download, stamp } from './download';
import { exportBackup } from './backup';

/**
 * A way to take data out of LifeLog. Adding one is adding an entry to `EXPORT_FORMATS`: the buttons of
 * Settings and of Organize are built from the list. `only` limits the file to these trackers (their
 * live entries and files), so a partial export carries nothing that was deleted.
 */
export interface ExportFormat {
  id: string;
  /** Button label. */
  label: Key;
  /** File extension, with what comes before it (`.lifelog.sqlite`). */
  extension: string;
  mime: string;
  build(only?: string[]): Promise<BlobPart>;
}

export const EXPORT_FORMATS = [
  {
    id: 'zip',
    label: 'settings.export.zip',
    extension: '.lifelog.zip',
    mime: 'application/zip',
    build: (only) => exportBackup(only),
  },
  {
    id: 'sqlite',
    label: 'settings.export.sqlite',
    extension: '.lifelog.sqlite',
    mime: 'application/vnd.sqlite3',
    build: async (only) => (await db.call('exportSqlite', only)) as BlobPart,
  },
  {
    id: 'json',
    label: 'settings.export.json',
    extension: '.json',
    mime: 'application/json',
    build: async (only) => JSON.stringify(await db.call('exportJson', only), null, 2),
  },
  {
    id: 'csv',
    label: 'settings.export.csv',
    extension: '.csv',
    mime: 'text/csv',
    build: async (only) => (await db.call('exportCsv', only)) as string,
  },
] as const satisfies readonly ExportFormat[];

export type ExportKind = (typeof EXPORT_FORMATS)[number]['id'];

/** Downloads an export in the given format. */
export async function exportAs(kind: ExportKind, only?: string[]): Promise<void> {
  const format: ExportFormat = EXPORT_FORMATS.find((f) => f.id === kind)!;
  download(await format.build(only), `lifelog-${stamp()}${format.extension}`, format.mime);
}
