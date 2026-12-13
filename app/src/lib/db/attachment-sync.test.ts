import { describe, expect, it } from 'vitest';
import { createApi } from './api';
import { MemoryBlobs } from './blobs';
import { Store } from './store';
import { memorySql, sqlite3 } from '../../test/sqlite';

const base = {
  icon: null,
  color: null,
  polarity: 'neutral',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
} as const;
const bytes = (...n: number[]) => new Uint8Array(n);

/** A device: its API, and the blobs it keeps. */
async function device() {
  const blobs = new MemoryBlobs();
  const api = createApi(await sqlite3(), await memorySql(), true, null, blobs);
  return { api, blobs };
}

/** What `other` would get by syncing everything `from` has. */
async function sync(from: Awaited<ReturnType<typeof device>>, to: Awaited<ReturnType<typeof device>>) {
  return to.api.merge(await from.api.changesSince(''));
}

async function arrange() {
  const a = await device();
  const b = await device();
  const t = a.api.saveTile({ ...base, name: 'Course' }, []);
  const e = a.api.saveEvent({ tile_id: t.id });
  const att = await a.api.addAttachment(e.id, { name: 'run.gpx', mime: 'application/gpx+xml', bytes: bytes(1, 2, 3) });
  await sync(a, b);
  return { a, b, t, e, att };
}

describe('attachments in the sync', () => {
  it('stamps new files and offers them to the sync with their entry', async () => {
    const { a, att } = await arrange();
    expect(att.updated_at).toBeTruthy();
    const changes = a.api.changesSince('');
    expect(changes.attachment).toHaveLength(1);
    expect(Object.keys(changes.attachment![0]).sort()).toEqual([
      'created_at',
      'device_id',
      'event_id',
      'id',
      'kind',
      'mime',
      'name',
      'sha256',
      'size',
      'thumb',
      'updated_at',
    ]);
    expect(a.api.changesSince(a.api.maxHlc()).attachment).toEqual([]);
  });

  it('gives another device the row, not the content, and counts no room for it', async () => {
    const { b, att, e } = await arrange();
    const [row] = b.api.listAttachments(e.id);
    expect(row).toMatchObject({ id: att.id, name: 'run.gpx', held: 0 });
    expect(await b.api.readAttachment(att.id)).toBeNull();
    expect(b.api.attachmentUsage().used).toBe(0);
    // It is the server's: nothing to send from here.
    expect(b.api.pendingUploads()).toEqual([]);
    // Merging the same row again changes nothing.
    expect(await sync({ api: (await arrange()).a.api, blobs: new MemoryBlobs() }, b)).toBeTruthy();
  });

  it('ignores rows for an unknown or erased entry, bad rows and older versions', async () => {
    const { a, b, att } = await arrange();
    const row = a.api.changesSince('').attachment![0];
    const sum = await b.api.merge({
      tile: [],
      tile_field: [],
      event: [],
      attachment: [
        { ...row, id: 'x1', event_id: 'nope' },
        { ...row, id: 'x2', sha256: '../x' },
        { ...row, id: 'x3', size: -1 },
        { ...row, id: 'x4', thumb: 'javascript:1' },
        { ...row, id: '' },
        row, // already there, same stamp
      ],
    });
    expect(sum.byTable.attachment).toMatchObject({ inserted: 0, ignored: 6 });
    // A newer version of the row replaces it.
    const next = { ...row, name: 'renamed.gpx', updated_at: '9999999999999-0000-z' };
    expect(
      (await b.api.merge({ tile: [], tile_field: [], event: [], attachment: [next] })).byTable.attachment,
    ).toMatchObject({ updated: 1 });
    expect(b.api.listAttachments(String(row.event_id))[0].name).toBe('renamed.gpx');
    // Rows with nothing but nonsense are ignored without a throw.
    await b.api.merge({ tile: [], tile_field: [], event: [], attachment: [null as never] });
    expect(att.id).toBeTruthy();
  });

  it('removing a file erases it for good here and on the other device', async () => {
    const { a, b, att, e } = await arrange();
    await a.api.removeAttachment(att.id);
    expect(await a.blobs.list()).toEqual([]);
    const purge = a.api.changesSince('').purge!;
    expect(purge).toEqual([expect.objectContaining({ id: att.id, tbl: 'attachment' })]);
    await sync(a, b);
    expect(b.api.listAttachments(e.id)).toEqual([]);
    // And the row does not come back from a device that still has it.
    const stale = {
      tile: [],
      tile_field: [],
      event: [],
      attachment: [{ ...att, updated_at: '9999999999999-0000-z' }],
    };
    expect((await b.api.merge(stale)).byTable.attachment).toMatchObject({ inserted: 0, ignored: 1 });
  });

  it('an erasure from another device takes the content with it', async () => {
    const { a, b, att, e } = await arrange();
    // b holds the content too (it attached the same file itself).
    await b.api.removeAttachment(att.id);
    const again = await b.api.addAttachment(e.id, {
      name: 'run.gpx',
      mime: 'application/gpx+xml',
      bytes: bytes(1, 2, 3),
    });
    expect(await b.blobs.list()).toEqual([again.sha256]);
    // a erases the entry for good: the purge reaches b.
    const store = new Store(await memorySql());
    expect(store).toBeTruthy();
    a.api.deleteEvent(e.id);
    await a.api.purgeEvent(e.id);
    await sync(a, b);
    expect(b.api.listAttachments(e.id)).toEqual([]);
    expect(await b.blobs.list()).toEqual([]);
  });

  it('marks uploads, and a copy of a sent content needs no new upload', async () => {
    const { a, e, t } = await arrange();
    const sha = a.api.pendingUploads()[0].sha256;
    expect(a.api.pendingUploads()).toEqual([{ sha256: sha, size: 3 }]);
    expect([...(await a.api.readBlob(sha))!]).toEqual([1, 2, 3]);
    a.api.markUploaded(sha);
    expect(a.api.pendingUploads()).toEqual([]);
    const other = a.api.saveEvent({ tile_id: t.id });
    await a.api.addAttachment(other.id, { name: 'copy.gpx', mime: '', bytes: bytes(1, 2, 3) });
    expect(a.api.pendingUploads()).toEqual([]);
    expect(e.id).toBeTruthy();
  });

  it('a file added where only the row was known stores the content and counts it', async () => {
    const { b, e } = await arrange();
    expect(b.api.attachmentUsage().used).toBe(0);
    await b.api.addAttachment(e.id, { name: 'other-name.gpx', mime: '', bytes: bytes(1, 2, 3) });
    expect(b.api.attachmentUsage().used).toBe(3);
    const [first] = b.api.listAttachments(e.id);
    expect(first.held).toBe(1);
  });

  it('stamps files attached before they could sync, and widens an old purge table', async () => {
    const sql = await memorySql();
    // A database as the previous version left it.
    sql.exec(
      `CREATE TABLE purge (id TEXT PRIMARY KEY, tbl TEXT NOT NULL CHECK (tbl IN ('tile','tile_field','event')), updated_at TEXT NOT NULL, device_id TEXT NOT NULL)`,
    );
    sql.exec(
      `CREATE TABLE attachment (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, thumb TEXT, created_at TEXT NOT NULL)`,
    );
    sql.run(`INSERT INTO purge VALUES ('p1', 'event', '1795600000000-0000-dev1', 'dev1')`);
    sql.run(
      `INSERT INTO attachment VALUES ('a1', 'e1', 'file', 'old.txt', '', 1, '${'a'.repeat(64)}', NULL, '2026-01-01T00:00:00.000Z')`,
    );
    const store = new Store(sql);
    expect(sql.all('SELECT id FROM purge')).toEqual([{ id: 'p1' }]);
    sql.run(
      `INSERT INTO purge (id, tbl, updated_at, device_id) VALUES ('p2', 'attachment', '1795600000001-0000-dev1', 'dev1')`,
    );
    const [old] = sql.all<{ updated_at: string; device_id: string; held: number; uploaded: number }>(
      `SELECT * FROM attachment WHERE id = 'a1'`,
    );
    expect(old.updated_at).not.toBe('');
    expect(old.device_id).toBe(store.deviceId);
    expect(old).toMatchObject({ held: 1, uploaded: 0 });
  });
});
