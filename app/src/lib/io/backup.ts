import { db } from '../db/client';
import type { Attachment } from '../db/attachments';
import { fileBytes } from '../attach';
import { readZipEntries, zipEntryStream, ZipWriter, type ZipEntry } from './zip';

/** Names inside a LifeLog backup archive. */
export const BACKUP_DB = 'lifelog.sqlite';
export const BACKUP_MANIFEST = 'attachments.json';
const FILES = 'files/';

/** A LifeLog backup (database + attached files) rather than, say, an Apple Health export. */
export function isBackup(entries: ZipEntry[]): boolean {
  return entries.some((e) => e.name === BACKUP_DB);
}

/** Attached files that a backup does not hold yet, by why (see `fetchFile`): one count per attachment. */
export interface MissingFiles {
  /** The server did not answer: trying again may bring them. */
  away: number;
  /** Nobody has their content any more. */
  gone: number;
}

export type MissingAnswer = 'retry' | 'save' | 'cancel';

/** How many attached files are in the archive so far, out of how many. */
export type ExportProgress = (done: number, total: number) => void;

/**
 * Database and attached files in one archive: what to keep, or to move to another device.
 * `only`: the ids of the tiles to keep (everything when omitted).
 * `ask`: called while some files cannot be had; a retry reads those only. Without it, the archive is
 * built without them. The manifest lists them all the same, and the import skips those with no content.
 */
export async function exportBackup(only?: string[]): Promise<Blob>;
export async function exportBackup(
  only: string[] | undefined,
  ask: (missing: MissingFiles) => Promise<MissingAnswer>,
  onprogress?: ExportProgress,
): Promise<Blob | null>;
export async function exportBackup(
  only?: string[],
  ask?: (missing: MissingFiles) => Promise<MissingAnswer>,
  onprogress?: ExportProgress,
): Promise<Blob | null> {
  const zip = new ZipWriter();
  zip.add(BACKUP_DB, (await db.call('exportSqlite', only)) as Uint8Array);
  const rows = (await db.call('allAttachments', only)) as Attachment[];
  zip.add(BACKUP_MANIFEST, new TextEncoder().encode(JSON.stringify(rows)));
  const done = new Set<string>();
  const total = new Set(rows.map((a) => a.sha256)).size;
  if (total) onprogress?.(0, total);
  for (;;) {
    const missing: MissingFiles = { away: 0, gone: 0 };
    const failed = new Map<string, 'away' | 'gone'>();
    for (const a of rows) {
      if (done.has(a.sha256)) continue;
      // The same content attached twice is read once per round, and counted twice.
      const bytes = failed.get(a.sha256) ?? (await fileBytes(a));
      if (typeof bytes === 'string') {
        failed.set(a.sha256, bytes);
        missing[bytes]++;
        continue;
      }
      zip.add(FILES + a.sha256, bytes);
      done.add(a.sha256);
      onprogress?.(done.size, total);
    }
    if (!ask || (!missing.away && !missing.gone)) break;
    const answer = await ask(missing);
    if (answer === 'cancel') return null;
    if (answer === 'save') break;
  }
  return zip.finish();
}

export interface BackupSummary {
  inserted: number;
  updated: number;
  ignored: number;
  stillDeleted: number;
  files: number;
  filesSkipped: number;
}

async function read(zip: Blob, e: ZipEntry): Promise<Uint8Array> {
  return new Uint8Array(await new Response(await zipEntryStream(zip, e)).arrayBuffer());
}

/** Merges the database of a backup, then puts back the files whose entry exists. */
export async function importBackup(zip: Blob): Promise<BackupSummary> {
  const entries = await readZipEntries(zip);
  const dbEntry = entries.find((e) => e.name === BACKUP_DB);
  if (!dbEntry) throw new Error('Not a LifeLog backup');
  const sum = await db.write('importFile', await read(zip, dbEntry));
  const out: BackupSummary = { ...sum, files: 0, filesSkipped: 0 };
  const manifest = entries.find((e) => e.name === BACKUP_MANIFEST);
  if (!manifest) return out;
  let rows: Attachment[];
  try {
    rows = JSON.parse(new TextDecoder().decode(await read(zip, manifest)));
  } catch {
    return out;
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const e = byName.get(FILES + row?.sha256);
    const ok = e && (await db.call('restoreAttachment', row, await read(zip, e)));
    if (ok) out.files++;
    else out.filesSkipped++;
  }
  if (out.files) db.changed();
  return out;
}
