import type { BlobStore } from './blobs';
import { RouteMap } from './route-map';
import { sha256Hex, uuidv7 } from './ids';
import type { Sql } from './sql';

/** What an attached file is, for the screens: an activity trace, a photo, or anything else. */
export type AttachmentKind = 'trace' | 'photo' | 'file';

export interface Attachment {
  id: string;
  event_id: string;
  kind: AttachmentKind;
  name: string;
  mime: string;
  size: number;
  /** SHA-256 of the content, in hex: its name in the blob store. */
  sha256: string;
  /** A small preview (a data URL), for photos. */
  thumb: string | null;
  created_at: string;
  /** Sync stamp. */
  updated_at?: string;
  /** 0 when the content is only on the server (this device never had it). */
  held?: number;
}

/** Stamps for rows that sync: the store's clock and device. */
export type Stamp = () => { updated_at: string; device_id: string };

/** A file bigger than this is refused, whatever room is left. */
export const MAX_FILE = 25 * 1024 * 1024;
/** Room for attached files on the device, until the user sets another (the browser may clear a site that takes too much). */
export const DEFAULT_CAP = 100 * 1024 * 1024;
const MAX_THUMB = 40_000;
const CAP_KEY = 'attachments.cap';

/**
 * Why an attachment is refused. The message is a code the screens turn into text:
 * `attachment:tooBig`, `attachment:full`, `attachment:noEvent`.
 */
export class AttachmentError extends Error {
  constructor(
    readonly code: 'tooBig' | 'full' | 'noEvent',
    readonly limit?: number,
  ) {
    super(`attachment:${code}`);
  }
}

const TRACE_EXT = /\.(gpx|fit|tcx)$/i;

export function kindOf(name: string, mime: string): AttachmentKind {
  if (TRACE_EXT.test(name)) return 'trace';
  if (mime.startsWith('image/')) return 'photo';
  return 'file';
}

/**
 * The files attached to entries: a row per file in the database (what it is, where it belongs),
 * and the content in a blob store. The rows sync with the server (the page then sends the
 * contents); they are not in the database export, the `.zip` export carries them.
 */
export class Attachments {
  constructor(
    private readonly sql: Sql,
    private readonly blobs: BlobStore,
    private readonly stamp: Stamp = () => ({ updated_at: new Date().toISOString(), device_id: '' }),
  ) {}

  /** Room for files, in bytes. */
  cap(): number {
    const [row] = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', [CAP_KEY]);
    const n = Number(row?.value);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_CAP;
  }

  setCap(bytes: number): void {
    this.sql.run('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
      CAP_KEY,
      String(Math.max(0, Math.floor(bytes))),
    ]);
  }

  /** Bytes taken by the files (each distinct content counted once). */
  used(): number {
    const [row] = this.sql.all<{ n: number | null }>(
      'SELECT SUM(size) AS n FROM (SELECT DISTINCT sha256, size FROM attachment WHERE held = 1)',
    );
    return row?.n ?? 0;
  }

  list(eventId: string): Attachment[] {
    return this.sql.all<Attachment>('SELECT * FROM attachment WHERE event_id = ? ORDER BY created_at, id', [eventId]);
  }

  /** How many files each of these entries carries (entries with none are left out). */
  counts(eventIds: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (let i = 0; i < eventIds.length; i += 500) {
      const part = eventIds.slice(i, i + 500);
      const rows = this.sql.all<{ event_id: string; n: number }>(
        `SELECT event_id, COUNT(*) AS n FROM attachment WHERE event_id IN (${part.map(() => '?').join(', ')}) GROUP BY event_id`,
        part,
      );
      for (const r of rows) out[r.event_id] = r.n;
    }
    return out;
  }

  /** The first route file (GPX, TCX, FIT) of each of these entries, else of another source's entry linked to it. */
  traces(eventIds: string[]): Record<string, Attachment> {
    const out: Record<string, Attachment> = {};
    for (let i = 0; i < eventIds.length; i += 500) {
      const part = eventIds.slice(i, i + 500);
      const rows = this.sql.all<Attachment>(
        `SELECT * FROM attachment WHERE kind = 'trace' AND event_id IN (${part.map(() => '?').join(', ')}) ORDER BY created_at, id`,
        part,
      );
      for (const r of rows) out[r.event_id] ??= r;
      const linked = this.sql.all<Attachment & { shown_as: string }>(
        `SELECT a.*, e.same_as AS shown_as FROM attachment a JOIN event e ON e.id = a.event_id
         WHERE a.kind = 'trace' AND e.deleted_at IS NULL AND e.same_as IN (${part.map(() => '?').join(', ')})
         ORDER BY a.created_at, a.id`,
        part,
      );
      for (const { shown_as, ...r } of linked) out[shown_as] ??= r;
    }
    return out;
  }

  /** Attaches a file to an entry. The same content attached twice to one entry is kept once. */
  async add(
    eventId: string,
    file: { name: string; mime: string; bytes: Uint8Array; thumb?: string | null },
  ): Promise<Attachment> {
    const [ev] = this.sql.all('SELECT 1 FROM event WHERE id = ? AND deleted_at IS NULL', [eventId]);
    if (!ev) throw new AttachmentError('noEvent');
    const size = file.bytes.byteLength;
    if (size > MAX_FILE) throw new AttachmentError('tooBig', MAX_FILE);
    const sha = await sha256Hex(file.bytes);
    const [same] = this.sql.all<Attachment>('SELECT * FROM attachment WHERE event_id = ? AND sha256 = ?', [
      eventId,
      sha,
    ]);
    if (same) {
      // The row came from the sync and this device never held the content: keep it now.
      if (!same.held) {
        if (this.used() + size > this.cap()) throw new AttachmentError('full', this.cap());
        await this.blobs.put(sha, file.bytes);
        this.sql.run('UPDATE attachment SET held = 1 WHERE sha256 = ?', [sha]);
        return { ...same, held: 1 };
      }
      return same;
    }
    const known = this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? AND held = 1 LIMIT 1', [sha]).length > 0;
    if (!known && this.used() + size > this.cap()) throw new AttachmentError('full', this.cap());
    if (!known) {
      await this.blobs.put(sha, file.bytes);
      this.sql.run('UPDATE attachment SET held = 1 WHERE sha256 = ?', [sha]);
    }
    const [sent] = this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? AND uploaded = 1 LIMIT 1', [sha]);
    const stamp = this.stamp();
    const row: Attachment = {
      id: uuidv7(),
      event_id: eventId,
      kind: kindOf(file.name, file.mime),
      name: file.name.slice(0, 200) || 'file',
      mime: file.mime.slice(0, 100),
      size,
      sha256: sha,
      thumb: file.thumb && file.thumb.startsWith('data:image/') && file.thumb.length <= MAX_THUMB ? file.thumb : null,
      created_at: new Date().toISOString(),
      updated_at: stamp.updated_at,
    };
    this.sql.run(
      'INSERT INTO attachment (id, event_id, kind, name, mime, size, sha256, thumb, created_at, updated_at, device_id, uploaded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        row.id,
        row.event_id,
        row.kind,
        row.name,
        row.mime,
        row.size,
        row.sha256,
        row.thumb,
        row.created_at,
        stamp.updated_at,
        stamp.device_id,
        sent ? 1 : 0,
      ],
    );
    return row;
  }

  /** The file and its content, or null when it is gone (or its content could not be read). */
  async read(id: string): Promise<{ attachment: Attachment; bytes: Uint8Array } | null> {
    const [attachment] = this.sql.all<Attachment>('SELECT * FROM attachment WHERE id = ?', [id]);
    if (!attachment) return null;
    const bytes = await this.blobs.get(attachment.sha256);
    return bytes ? { attachment, bytes } : null;
  }

  /** Every file's row, for a backup. */
  all(only?: string[]): Attachment[] {
    if (!only) return this.sql.all<Attachment>('SELECT * FROM attachment ORDER BY created_at, id');
    // Only the files of live entries of these tiles.
    const marks = only.map(() => '?').join(', ');
    return this.sql.all<Attachment>(
      `SELECT * FROM attachment WHERE event_id IN
         (SELECT id FROM event WHERE deleted_at IS NULL AND tile_id IN (${marks})) ORDER BY created_at, id`,
      only,
    );
  }

  /**
   * Puts back a file from a backup, with its own id and date. Skipped (false) when it is already
   * here, when its entry is not, when the content does not match its checksum, or when it does
   * not fit any more.
   */
  async restore(row: Attachment, bytes: Uint8Array): Promise<boolean> {
    const [have] = this.sql.all('SELECT 1 FROM attachment WHERE id = ?', [row.id]);
    const [ev] = this.sql.all('SELECT 1 FROM event WHERE id = ? AND deleted_at IS NULL', [row.event_id]);
    if (have || !ev || bytes.byteLength > MAX_FILE || (await sha256Hex(bytes)) !== row.sha256) return false;
    const known =
      this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? AND held = 1 LIMIT 1', [row.sha256]).length > 0;
    if (!known) {
      if (this.used() + bytes.byteLength > this.cap()) return false;
      await this.blobs.put(row.sha256, bytes);
      this.sql.run('UPDATE attachment SET held = 1 WHERE sha256 = ?', [row.sha256]);
    }
    const [sent] = this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? AND uploaded = 1 LIMIT 1', [row.sha256]);
    const stamp = this.stamp();
    this.sql.run(
      'INSERT INTO attachment (id, event_id, kind, name, mime, size, sha256, thumb, created_at, updated_at, device_id, uploaded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        row.id,
        row.event_id,
        kindOf(row.name, row.mime),
        row.name.slice(0, 200),
        row.mime.slice(0, 100),
        bytes.byteLength,
        row.sha256,
        row.thumb?.startsWith('data:image/') && row.thumb.length <= MAX_THUMB ? row.thumb : null,
        row.created_at,
        stamp.updated_at,
        stamp.device_id,
        sent ? 1 : 0,
      ],
    );
    return true;
  }

  async remove(id: string): Promise<void> {
    const [a] = this.sql.all<Attachment>('SELECT * FROM attachment WHERE id = ?', [id]);
    if (!a) return;
    const stamp = this.stamp();
    // The row is erased for good, and the erasure travels so that the other devices forget it too.
    this.sql.run(
      'INSERT INTO purge (id, tbl, updated_at, device_id) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, device_id = excluded.device_id, lifted = 0 WHERE purge.lifted = 1',
      [id, 'attachment', stamp.updated_at, stamp.device_id],
    );
    this.sql.run('DELETE FROM attachment WHERE id = ?', [id]);
    await this.dropIfUnused(a.sha256);
  }

  /** Contents this device holds that the server has not received yet (one per distinct content). */
  pendingUploads(): { sha256: string; size: number }[] {
    return this.sql.all<{ sha256: string; size: number }>(
      'SELECT sha256, MAX(size) AS size FROM attachment WHERE uploaded = 0 AND held = 1 GROUP BY sha256 ORDER BY MIN(created_at)',
    );
  }

  markUploaded(sha: string): void {
    this.sql.run('UPDATE attachment SET uploaded = 1 WHERE sha256 = ?', [sha]);
  }

  /** A stored content by its name, for the page to send it. */
  readBlob(sha: string): Promise<Uint8Array | null> {
    return this.blobs.get(sha);
  }

  /** Every distinct content some row refers to. */
  shas(): string[] {
    return this.sql.all<{ sha256: string }>('SELECT DISTINCT sha256 FROM attachment').map((r) => r.sha256);
  }

  /** Drops, among `shas`, the contents no row refers to any more. */
  async dropUnused(shas: Iterable<string>): Promise<void> {
    for (const sha of shas) await this.dropIfUnused(sha);
  }

  private async dropIfUnused(sha: string): Promise<void> {
    if (!this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? LIMIT 1', [sha]).length) {
      // The places a route went are private: they go with the file (ADR 0088).
      new RouteMap(this.sql).forget(sha);
      await this.blobs.remove(sha);
    }
  }

  /**
   * Forgets the files of entries that no longer exist (erased for good, or gone with their
   * tile), and the stored content no file refers to any more. Run after anything that can
   * erase entries, so that « delete for good » really deletes. `full` also looks for stray
   * content in the store itself (a crash between writing a file and its row): it lists every
   * file, so it is left for startup. Returns how many files were dropped.
   */
  async sweep(full = false): Promise<number> {
    const orphans = this.sql.all<{ sha256: string }>(
      'SELECT sha256 FROM attachment WHERE event_id NOT IN (SELECT id FROM event)',
    );
    if (orphans.length) this.sql.run('DELETE FROM attachment WHERE event_id NOT IN (SELECT id FROM event)');
    for (const sha of new Set(orphans.map((o) => o.sha256))) await this.dropIfUnused(sha);
    if (full) {
      new RouteMap(this.sql).prune();
      const wanted = new Set(
        this.sql.all<{ sha256: string }>('SELECT DISTINCT sha256 FROM attachment').map((r) => r.sha256),
      );
      for (const name of await this.blobs.list()) if (!wanted.has(name)) await this.blobs.remove(name);
    }
    return orphans.length;
  }
}
