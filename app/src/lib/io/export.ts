import { db } from '../db/client';
import type { Key } from '../i18n/fr';
import { t } from '../i18n/index.svelte';
import { choose, type Choice } from '../confirm.svelte';
import { download, stamp } from './download';
import { exportBackup, type ExportProgress, type MissingAnswer, type MissingFiles } from './backup';

/**
 * A way to take data out of LifeLog. Adding one is adding an entry to `EXPORT_FORMATS`: the buttons of
 * Settings and of Organize are built from the list. `only` limits the file to these tiles (their
 * live entries and files), so a partial export carries nothing that was deleted.
 */
export interface ExportFormat {
  id: string;
  /** Button label. */
  label: Key;
  /** File extension, with what comes before it (`.lifelog.sqlite`). */
  extension: string;
  mime: string;
  /** The content of the file, or null when the person gave the export up. */
  build(only?: string[], onprogress?: ExportProgress): Promise<BlobPart | null>;
}

/** Says which attached files the archive would lack; retrying is offered when it can help. */
async function askMissing({ away, gone }: MissingFiles): Promise<MissingAnswer> {
  const lines = [away ? t('export.missing.away', { n: away }) : '', gone ? t('export.missing.gone', { n: gone }) : ''];
  const choices: Choice<MissingAnswer>[] = [{ label: t('export.missing.save'), value: 'save' }];
  if (away) choices.push({ label: t('storage.retry'), value: 'retry' });
  return (await choose(lines.filter(Boolean).join('\n'), choices)) ?? 'cancel';
}

export const EXPORT_FORMATS = [
  {
    id: 'zip',
    label: 'settings.export.zip',
    extension: '.lifelog.zip',
    mime: 'application/zip',
    build: (only, onprogress) => exportBackup(only, askMissing, onprogress),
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
export async function exportAs(kind: ExportKind, only?: string[], onprogress?: ExportProgress): Promise<void> {
  const format: ExportFormat = EXPORT_FORMATS.find((f) => f.id === kind)!;
  const content = await format.build(only, onprogress);
  if (content !== null) download(content, `lifelog-${stamp()}${format.extension}`, format.mime);
}
