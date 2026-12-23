import { describe, expect, it, vi } from 'vitest';
import { Store } from './store';
import { Attachments, AttachmentError, DEFAULT_CAP, MAX_FILE, kindOf } from './attachments';
import { MemoryBlobs, OpfsBlobs } from './blobs';
import { createApi } from './api';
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

async function setup() {
  const sql = await memorySql();
  const store = new Store(sql);
  const blobs = new MemoryBlobs();
  const atts = new Attachments(sql, blobs);
  const tile = store.saveTile({ ...base, name: 'Course' }, []);
  const event = store.saveEvent({ tile_id: tile.id });
  return { sql, store, blobs, atts, tile, event };
}

describe('Attachments', () => {
  it('attaches a file, lists it and reads it back', async () => {
    const { atts, event, blobs } = await setup();
    const a = await atts.add(event.id, { name: 'morning.gpx', mime: 'application/gpx+xml', bytes: bytes(1, 2, 3) });
    expect(a).toMatchObject({ event_id: event.id, kind: 'trace', name: 'morning.gpx', size: 3 });
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(atts.list(event.id)).toHaveLength(1);
    expect(atts.counts([event.id, 'nope'])).toEqual({ [event.id]: 1 });
    const read = await atts.read(a.id);
    expect([...read!.bytes]).toEqual([1, 2, 3]);
    expect(await blobs.list()).toEqual([a.sha256]);
    expect(atts.used()).toBe(3);
  });

  it('keeps one copy of the same content, and one row per entry', async () => {
    const { atts, event, store, tile, blobs } = await setup();
    const other = store.saveEvent({ tile_id: tile.id });
    const a = await atts.add(event.id, { name: 'a.jpg', mime: 'image/jpeg', bytes: bytes(9, 9) });
    const again = await atts.add(event.id, { name: 'renamed.jpg', mime: 'image/jpeg', bytes: bytes(9, 9) });
    expect(again.id).toBe(a.id);
    const b = await atts.add(other.id, { name: 'b.jpg', mime: 'image/jpeg', bytes: bytes(9, 9) });
    expect(b.id).not.toBe(a.id);
    expect(await blobs.list()).toHaveLength(1);
    expect(atts.used()).toBe(2);
    await atts.remove(a.id);
    expect(await blobs.list()).toHaveLength(1);
    await atts.remove(b.id);
    expect(await blobs.list()).toHaveLength(0);
    await atts.remove('unknown');
  });

  it('refuses what has no entry, what is too big, and what does not fit', async () => {
    const { atts, event } = await setup();
    await expect(atts.add('missing', { name: 'x', mime: '', bytes: bytes(1) })).rejects.toMatchObject({
      code: 'noEvent',
      message: 'attachment:noEvent',
    });
    await expect(
      atts.add(event.id, { name: 'x', mime: '', bytes: new Uint8Array(MAX_FILE + 1) }),
    ).rejects.toBeInstanceOf(AttachmentError);
    expect(atts.cap()).toBe(DEFAULT_CAP);
    atts.setCap(4);
    await atts.add(event.id, { name: 'a', mime: '', bytes: bytes(1, 2, 3) });
    await expect(atts.add(event.id, { name: 'b', mime: '', bytes: bytes(4, 5) })).rejects.toMatchObject({
      code: 'full',
      limit: 4,
    });
    // Content already stored costs nothing more.
    await expect(atts.add(event.id, { name: 'same', mime: '', bytes: bytes(1, 2, 3) })).resolves.toBeTruthy();
    atts.setCap(-5);
    expect(atts.cap()).toBe(DEFAULT_CAP);
  });

  it('keeps a thumbnail only when it is a small image', async () => {
    const { atts, event } = await setup();
    const ok = await atts.add(event.id, {
      name: 'a.png',
      mime: 'image/png',
      bytes: bytes(1),
      thumb: 'data:image/jpeg;base64,AAAA',
    });
    expect(ok.thumb).toBe('data:image/jpeg;base64,AAAA');
    const bad = await atts.add(event.id, {
      name: 'b.png',
      mime: 'image/png',
      bytes: bytes(2),
      thumb: 'javascript:alert(1)',
    });
    expect(bad.thumb).toBeNull();
    const big = await atts.add(event.id, {
      name: 'c.png',
      mime: 'image/png',
      bytes: bytes(3),
      thumb: 'data:image/png;base64,' + 'A'.repeat(50_000),
    });
    expect(big.thumb).toBeNull();
  });

  it('classifies files', () => {
    expect(kindOf('run.GPX', '')).toBe('trace');
    expect(kindOf('x.fit', 'application/octet-stream')).toBe('trace');
    expect(kindOf('x.heic', 'image/heic')).toBe('photo');
    expect(kindOf('notes.pdf', 'application/pdf')).toBe('file');
  });

  it('reads nothing when the content is gone', async () => {
    const { atts, event, blobs } = await setup();
    const a = await atts.add(event.id, { name: 'a', mime: '', bytes: bytes(1) });
    await blobs.remove(a.sha256);
    expect(await atts.read(a.id)).toBeNull();
    expect(await atts.read('nope')).toBeNull();
  });

  it('sweeps the files of erased entries and stray content', async () => {
    const { atts, sql, event, blobs } = await setup();
    const a = await atts.add(event.id, { name: 'a', mime: '', bytes: bytes(1) });
    await blobs.put('stray', bytes(7));
    expect(await atts.sweep()).toBe(0);
    expect(await blobs.list()).toContain('stray');
    expect(await atts.sweep(true)).toBe(0);
    expect(await blobs.list()).toEqual([a.sha256]);
    sql.run('DELETE FROM event WHERE id = ?', [event.id]);
    expect(await atts.sweep()).toBe(1);
    expect(atts.list(event.id)).toEqual([]);
    expect(await blobs.list()).toEqual([]);
  });
});

describe('erasing for good', () => {
  it('drops the files of an entry erased from the trash, and of a whole tile', async () => {
    const blobs = new MemoryBlobs();
    const api = createApi(await sqlite3(), await memorySql(), true, null, blobs);
    const t1 = api.saveTile({ ...base, name: 'One' }, []);
    const t2 = api.saveTile({ ...base, name: 'Two' }, []);
    const e1 = api.saveEvent({ tile_id: t1.id });
    const e2 = api.saveEvent({ tile_id: t2.id });
    const a1 = await api.addAttachment(e1.id, { name: 'a', mime: '', bytes: bytes(1) });
    await api.addAttachment(e2.id, { name: 'b', mime: '', bytes: bytes(2) });
    expect(await blobs.list()).toHaveLength(2);
    // Deleted but still in the trash: the file stays, so a restore brings it back.
    api.deleteEvent(e1.id);
    expect(api.listAttachments(e1.id)).toHaveLength(1);
    await api.purgeEvent(e1.id);
    expect(api.listAttachments(e1.id)).toEqual([]);
    expect(await api.readAttachment(a1.id)).toBeNull();
    expect(await blobs.list()).toHaveLength(1);
    api.deleteTile(t2.id);
    await api.purgeTile(t2.id);
    expect(await blobs.list()).toEqual([]);
    expect(api.attachmentUsage()).toEqual({ used: 0, cap: DEFAULT_CAP });
  });

  it('drops the files when emptying the trash or merging an erasure', async () => {
    const blobs = new MemoryBlobs();
    const api = createApi(await sqlite3(), await memorySql(), true, null, blobs);
    const t = api.saveTile({ ...base, name: 'One' }, []);
    const e = api.saveEvent({ tile_id: t.id });
    await api.addAttachment(e.id, { name: 'a', mime: '', bytes: bytes(1) });
    api.deleteEvent(e.id);
    await api.emptyTrash();
    expect(await blobs.list()).toEqual([]);

    const e2 = api.saveEvent({ tile_id: t.id });
    await api.addAttachment(e2.id, { name: 'b', mime: '', bytes: bytes(2) });
    await api.merge({
      tile: [],
      tile_field: [],
      event: [],
      purge: [{ id: e2.id, tbl: 'event', updated_at: '9999-01-01T00:00:00.000Z-0000-x', device_id: 'x' }],
    });
    expect(await blobs.list()).toEqual([]);
    api.setAttachmentCap(10);
    expect(api.attachmentUsage().cap).toBe(10);
    expect(api.attachmentCounts([e.id])).toEqual({});
  });
});

// A minimal stand-in for the origin-private file system, enough to run OpfsBlobs.
function fakeDir() {
  const files = new Map<string, Uint8Array>();
  const notFound = () => new DOMException('missing', 'NotFoundError');
  const dir = {
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      if (!files.has(name)) {
        if (!opts?.create) throw notFound();
        files.set(name, new Uint8Array());
      }
      return {
        createSyncAccessHandle: async () => ({
          truncate: () => files.set(name, new Uint8Array()),
          write: (b: Uint8Array) => files.set(name, b.slice()),
          flush: () => {},
          close: () => {},
        }),
        getFile: async () => ({ arrayBuffer: async () => files.get(name)!.slice().buffer }),
      };
    },
    removeEntry: async (name: string) => {
      if (!files.delete(name)) throw notFound();
    },
    keys: async function* () {
      yield* files.keys();
    },
  };
  return { dir, files };
}

describe('OpfsBlobs', () => {
  it('stores, reads, lists and removes files', async () => {
    const { dir } = fakeDir();
    const root = { getDirectoryHandle: async () => dir };
    const original = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
    try {
      const blobs = await OpfsBlobs.open();
      await blobs.put('abc', bytes(1, 2));
      expect([...(await blobs.get('abc'))!]).toEqual([1, 2]);
      expect(await blobs.get('zzz')).toBeNull();
      expect(await blobs.list()).toEqual(['abc']);
      await blobs.remove('abc');
      await blobs.remove('abc');
      expect(await blobs.list()).toEqual([]);
    } finally {
      if (original) Object.defineProperty(navigator, 'storage', original);
      else delete (navigator as unknown as Record<string, unknown>).storage;
    }
  });

  it('gives the first route file of each entry', async () => {
    const { event, atts } = await setup();
    await atts.add(event.id, { name: 'note.txt', mime: 'text/plain', bytes: new Uint8Array([1]) });
    expect(atts.traces([event.id])).toEqual({});
    // Two files of the same millisecond have no order: give each its own.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime('2026-11-01T10:00:00Z');
      const trace = await atts.add(event.id, { name: 'a.gpx', mime: '', bytes: new Uint8Array([2]) });
      vi.setSystemTime('2026-11-01T10:00:01Z');
      await atts.add(event.id, { name: 'b.gpx', mime: '', bytes: new Uint8Array([3]) });
      expect(atts.traces([event.id, 'nope'])).toEqual({ [event.id]: expect.objectContaining({ name: trace.name }) });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives an entry the route of another entry linked to it', async () => {
    const { store, event, atts } = await setup();
    const other = store.saveEvent({ tile_id: event.tile_id });
    const trace = await atts.add(other.id, { name: 'a.gpx', mime: '', bytes: new Uint8Array([2]) });
    expect(atts.traces([event.id])).toEqual({});
    store.linkEvents(event.id, other.id);
    expect(atts.traces([event.id])).toEqual({
      [event.id]: expect.objectContaining({ id: trace.id, event_id: other.id }),
    });
  });
});
