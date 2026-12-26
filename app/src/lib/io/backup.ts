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

/**
 * Database and attached files in one archive: what to keep, or to move to another device.
 * `only`: the ids of the tiles to keep (everything when omitted).
 */
export async function exportBackup(only?: string[]): Promise<Blob> {
  const zip = new ZipWriter();
  zip.add(BACKUP_DB, (await db.call('exportSqlite', only)) as Uint8Array);
  const rows = (await db.call('allAttachments', only)) as Attachment[];
  zip.add(BACKUP_MANIFEST, new TextEncoder().encode(JSON.stringify(rows)));
  const done = new Set<string>();
  for (const a of rows) {
    if (done.has(a.sha256)) continue;
    const bytes = await fileBytes(a);
    if (typeof bytes === 'string') continue; // content lost or out of reach: the manifest still lists it, the import skips it
    zip.add(FILES + a.sha256, bytes);
    done.add(a.sha256);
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
