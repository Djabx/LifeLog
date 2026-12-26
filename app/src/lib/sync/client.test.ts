import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeServer, json } from '../../test/server';
import { resetDb, rawApi } from '../../test/db';
import { memorySql } from '../../test/sqlite';
import { Store } from '../db/store';

vi.mock('./webauthn', () => ({
  supported: () => true,
  get: vi.fn(async () => ({ id: 'cred-get' })),
  create: vi.fn(async () => ({ id: 'cred-create' })),
}));

/** Fresh modules for each test: the client keeps its timers and its running sync at module level. */
async function load() {
  vi.resetModules();
  const client = await import('./client');
  const { sync } = await import('./sync.svelte');
  const { db } = await import('../db/client');
  const { app } = await import('../state.svelte');
  return { ...client, sync, db, app };
}

const tile = {
  name: 'Run',
  icon: '🏃',
  color: null,
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
} as const;

/** Rows created on another device. */
async function remoteRows(n = 1) {
  const other = new Store(await memorySql());
  const t = other.saveTile({ ...tile, name: 'Remote' });
  for (let i = 0; i < n; i++) other.saveEvent({ tile_id: t.id });
  return other.snapshot();
}

let server: FakeServer;

beforeEach(async () => {
  await resetDb();
  server = new FakeServer();
  server.install();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('api', () => {
  it('sends JSON and reads JSON', async () => {
    const { api } = await load();
    server.handlers.push(({ url, body }) => (url.pathname === '/echo' ? json({ got: body }) : undefined));
    await expect(api('/echo', { method: 'POST', json: { a: 1 } })).resolves.toEqual({ got: { a: 1 } });
  });

  it('returns nothing on 204', async () => {
    const { api } = await load();
    await expect(api('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });

  it('throws the server error message with the status', async () => {
    const { api, HttpError } = await load();
    server.handlers.push(() => json({ error: 'nope' }, 403));
    const err = await api('/x').catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 403, message: 'nope' });
  });

  it('writes a coded error in the language of the screen, and keeps the server text for an unknown code', async () => {
    const { api } = await load();
    server.handlers.push(() =>
      json({ error: 'Lichess a répondu 500', code: 'lichess.status', args: { status: 500 } }, 400),
    );
    await expect(api('/x')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('500') });
    server.handlers.length = 0;
    server.handlers.push(() => json({ error: 'texte du serveur', code: 'new.thing', args: {} }, 400));
    await expect(api('/x')).rejects.toMatchObject({ message: 'texte du serveur' });
  });

  it('falls back to the status text when the body is not JSON', async () => {
    const { api } = await load();
    server.handlers.push(() => new Response('<html>', { status: 502, statusText: 'Bad Gateway' }));
    await expect(api('/x')).rejects.toMatchObject({ status: 502, message: 'Bad Gateway' });
  });
});

describe('account', () => {
  it('loads the signed-in user', async () => {
    const { loadMe, sync } = await load();
    server.identities = [
      {
        id: 'i1',
        kind: 'passkey',
        provider: 'passkey',
        label: 'Phone',
        created_at: '2026-01-01T00:00:00Z',
        last_used_at: null,
      },
    ];
    await loadMe();
    expect(sync.user).toEqual({ id: 'u1', display_name: 'Alex' });
    expect(sync.identities).toHaveLength(1);
  });

  it('clears the user on 401', async () => {
    const { loadMe, sync } = await load();
    sync.user = { id: 'old', display_name: null };
    server.user = null;
    await loadMe();
    expect(sync.user).toBeNull();
    expect(sync.identities).toEqual([]);
  });

  it('lets other errors through', async () => {
    const { loadMe } = await load();
    server.handlers.push(() => json({ error: 'down' }, 500));
    await expect(loadMe()).rejects.toThrow('down');
  });

  it('signs in with a passkey, then syncs', async () => {
    const { passkeyLogin, sync } = await load();
    const webauthn = await import('./webauthn');
    sync.mode = 'server';
    server.handlers.push(({ url, body }) => {
      if (url.pathname === '/auth/passkey/login/start') return json({ key: 'k1', options: { publicKey: {} } });
      if (url.pathname === '/auth/passkey/login/finish') {
        expect(body).toEqual({ key: 'k1', credential: { id: 'cred-get' } });
        return json(null, 204);
      }
    });
    await passkeyLogin();
    expect(webauthn.get).toHaveBeenCalledWith({ publicKey: {} });
    expect(sync.user?.id).toBe('u1');
    await vi.waitFor(() => expect(server.calls.some((c) => c.startsWith('GET /api/v1/changes'))).toBe(true));
  });

  it('creates an account with a passkey', async () => {
    const { passkeyRegister, sync } = await load();
    const bodies: unknown[] = [];
    server.handlers.push(({ url, body }) => {
      if (url.pathname === '/auth/passkey/register/start') {
        bodies.push(body);
        return json({ key: 'k2', options: { publicKey: {} } });
      }
      if (url.pathname === '/auth/passkey/register/finish') {
        bodies.push(body);
        return json(null, 204);
      }
    });
    await passkeyRegister('Alex', 'Laptop');
    expect(bodies).toEqual([
      { display_name: 'Alex' },
      { key: 'k2', credential: { id: 'cred-create' }, label: 'Laptop' },
    ]);
    expect(sync.user?.id).toBe('u1');

    bodies.length = 0;
    await passkeyRegister();
    expect(bodies).toEqual([{ display_name: null }, { key: 'k2', credential: { id: 'cred-create' }, label: null }]);
  });

  it('signs out', async () => {
    const { logout, sync } = await load();
    sync.user = { id: 'u1', display_name: null };
    sync.identities = [
      { id: 'i', kind: 'oidc', provider: 'authelia', label: null, created_at: '', last_used_at: null },
    ];
    await logout();
    expect(server.calls).toContain('POST /auth/logout');
    expect(sync.user).toBeNull();
    expect(sync.identities).toEqual([]);
  });
});

describe('syncNow', () => {
  async function signedIn() {
    const m = await load();
    m.sync.mode = 'server';
    m.sync.user = { id: 'u1', display_name: 'Alex' };
    return m;
  }

  it('does nothing without a server or a user', async () => {
    const m = await load();
    await m.syncNow();
    m.sync.mode = 'server';
    await m.syncNow();
    expect(server.calls).toEqual([]);
  });

  it('does nothing in a tab that gave the database away', async () => {
    const m = await signedIn();
    m.app.displaced = true;
    await m.syncNow();
    expect(server.calls).toEqual([]);
  });

  it('pushes local changes once, then pulls', async () => {
    const m = await signedIn();
    await m.db.write('saveTile', { ...tile }, []);
    await m.syncNow();
    expect(server.pushes).toHaveLength(1);
    expect(server.pushes[0].tile).toHaveLength(1);
    expect(m.sync.status).toBe('idle');
    expect(m.sync.lastSyncAt).not.toBeNull();

    const st = await m.db.call('getSyncState');
    expect(st).toMatchObject({ userId: 'u1', cursor: 1 });
    expect(st.pushedHlc).toBe(await m.db.call('maxHlc'));

    // Nothing new: no second push.
    await m.syncNow();
    expect(server.pushes).toHaveLength(1);
  });

  it('fills the columns the app just added from the server before pushing (ADR 0001)', async () => {
    const m = await signedIn();
    const api = await rawApi();
    const t = api.saveTile({ ...tile }, []);
    const row = api.changesSince('').tile[0];
    // Seen by the server with a value this device never had.
    server.seed({ tile: [{ ...row, hide_log: 1 }] });
    await m.db.call('setSyncState', { cursor: 5, pushedHlc: '', lastSyncAt: null, userId: 'u1' });
    api.setRefill(['tile.hide_log']);
    await m.syncNow();
    expect(server.calls.findIndex((c) => c.startsWith('GET /api/v1/changes?since=0'))).toBeLessThan(
      server.calls.findIndex((c) => c.startsWith('POST /api/v1/changes')),
    );
    expect(server.pushes[0].tile.find((r) => r.id === t.id)?.hide_log).toBe(1);
    expect(api.refill()).toEqual([]);
  });

  it('pushes in chunks of 2000 rows', async () => {
    const m = await signedIn();
    const api = await rawApi();
    const t = api.saveTile({ ...tile }, []);
    for (let i = 0; i < 2100; i++) api.saveEvent({ tile_id: t.id });
    await m.syncNow();
    expect(
      server.pushes.map((c) => c.tile.length + c.event.length + c.tile_field.length + (c.purge?.length ?? 0)),
    ).toEqual([2000, 101]);
  });

  it('resumes a push cut short after the last page sent', async () => {
    const m = await signedIn();
    const api = await rawApi();
    const t = api.saveTile({ ...tile }, []);
    for (let i = 0; i < 2100; i++) api.saveEvent({ tile_id: t.id });
    let posts = 0;
    server.handlers.push(({ method, url }) =>
      method === 'POST' && url.pathname === '/api/v1/changes' && ++posts === 2
        ? new Response('{}', { status: 503 })
        : undefined,
    );
    await m.syncNow();
    expect(server.pushes).toHaveLength(1);
    await m.syncNow();
    expect(server.pushes.map((c) => c.event.length + c.tile.length)).toEqual([2000, 101]);
  });

  it('pulls remote changes page by page and tells the screens', async () => {
    const m = await signedIn();
    server.seed(await remoteRows(1200));
    const seen: boolean[] = [];
    m.db.subscribe((remote) => seen.push(remote));
    await m.syncNow();
    expect(server.calls.filter((c) => c.startsWith('GET /api/v1/changes'))).toEqual([
      'GET /api/v1/changes?since=0&limit=1000',
      'GET /api/v1/changes?since=1000&limit=1000',
    ]);
    expect(await m.db.call('listAllEvents')).toHaveLength(1200);
    expect(seen).toEqual([true]);
  });

  it('tells the screens when another device emptied the trash', async () => {
    const m = await signedIn();
    // Both devices hold a trashed entry.
    const other = new Store(await memorySql());
    const t = other.saveTile({ ...tile, name: 'Shared' });
    const e = other.saveEvent({ tile_id: t.id });
    other.deleteEvent(e.id);
    server.seed(other.snapshot());
    await m.syncNow();
    expect(await m.db.call('listDeletedEvents')).toHaveLength(1);

    // The other device empties its trash: only an erasure comes down.
    other.emptyTrash();
    server.seed({ purge: other.changesSince('').purge });
    const seen: boolean[] = [];
    m.db.subscribe((remote) => seen.push(remote));
    await m.syncNow();
    expect(await m.db.call('listDeletedEvents')).toHaveLength(0);
    expect(seen).toEqual([true]);
  });

  it('does not tell the screens when nothing changed', async () => {
    const m = await signedIn();
    const seen: boolean[] = [];
    m.db.subscribe((remote) => seen.push(remote));
    await m.syncNow();
    expect(seen).toEqual([]);
  });

  it('sends the looks of the sources and receives those of other devices', async () => {
    const m = await signedIn();
    await m.db.write('setSourceLook', 'strava', 'Sorties', '🚵');
    await m.syncNow();
    expect(server.pushes[0].source_look).toEqual([
      expect.objectContaining({ id: 'strava', name: 'Sorties', icon: '🚵' }),
    ]);

    server.seed({
      source_look: [
        { id: 'health', name: null, icon: '💗', updated_at: '9999999999999-0000-other', device_id: 'other' },
      ],
    });
    await m.syncNow();
    expect(await m.db.call('sourceLooks')).toEqual(expect.arrayContaining([{ id: 'health', name: null, icon: '💗' }]));
  });

  it('starts over when another account signs in', async () => {
    const m = await signedIn();
    await m.db.call('setSyncState', { cursor: 42, pushedHlc: 'zzz', lastSyncAt: null, userId: 'someone-else' });
    await m.db.write('saveTile', { ...tile }, []);
    await m.syncNow();
    expect(server.calls).toContain('GET /api/v1/changes?since=0&limit=1000');
    expect(server.pushes).toHaveLength(1);
  });

  it('signs out when the session expired', async () => {
    const m = await signedIn();
    server.user = null;
    await m.syncNow();
    expect(m.sync.user).toBeNull();
    expect(m.sync.status).toBe('idle');
  });

  it('reports other errors', async () => {
    const m = await signedIn();
    server.handlers.push(() => json({ error: 'disk full' }, 500));
    await m.syncNow();
    expect(m.sync.status).toBe('error');
    expect(m.sync.error).toBe('disk full');

    server.handlers = [() => Promise.reject('offline')];
    await m.syncNow();
    expect(m.sync.error).toBe('offline');

    server.handlers = [];
    await m.syncNow();
    expect(m.sync.status).toBe('idle');
    expect(m.sync.error).toBe('');
  });

  it('runs one sync at a time, and once more when asked during it', async () => {
    const m = await signedIn();
    const a = m.syncNow();
    const b = m.syncNow();
    expect(b).toBe(a);
    await a;
    expect(server.calls.filter((c) => c.startsWith('GET /api/v1/changes'))).toHaveLength(2);
  });
});

describe('links of merged tiles', () => {
  const answer = { moved: 1, duplicates: 0, skipped: 0, moves: [{ table: 'x', col: 'y', id: 'l1', from: 'b' }] };
  let told: unknown[];
  let status: number;

  /** A synced device where one tile was just merged into another. */
  async function merged() {
    const c = await load();
    const api = await rawApi();
    c.sync.mode = 'server';
    c.sync.user = { id: 'u1', display_name: 'Alex' };
    const a = api.saveTile({ ...tile, name: 'A' }, []).id;
    const b = api.saveTile({ ...tile, name: 'B' }, []).id;
    await c.syncNow();
    told = [];
    status = 200;
    server.handlers.push(({ url, body }) => {
      if (!url.pathname.startsWith('/api/v1/tiles/')) return undefined;
      told.push(body);
      return json(status === 200 ? answer : { error: 'no' }, status);
    });
    const { undo } = api.mergeTiles(a, [{ id: b, fields: {} }]);
    return { c, api, a, b, undo };
  }

  it('tells the server once the merge is pushed', async () => {
    const { c, a, b, undo } = await merged();
    await expect(c.mergeLinks(undo.links)).resolves.toEqual(answer);
    expect(told).toEqual([{ target: a, sources: [b] }]);
    const last = (x: string) => server.calls.map((k) => k.startsWith(x)).lastIndexOf(true);
    expect(last('POST /api/v1/changes')).toBeLessThan(last('POST /api/v1/tiles/merge-links'));
    await c.syncNow();
    expect(told).toHaveLength(1);
    // Undone: the links go back.
    await c.undoMerge(undo);
    expect(told[1]).toEqual({ target: a, moves: answer.moves });
  });

  it('sends a merge made during the sync before it tells the server', async () => {
    const { c, api, a, undo } = await merged();
    await c.mergeLinks(undo.links);
    const d = api.saveTile({ ...tile, name: 'D' }, []).id;
    let done = false;
    let known: boolean | undefined;
    server.handlers.unshift(({ method, url }) => {
      if (method === 'GET' && url.pathname === '/api/v1/changes' && !done) {
        done = true;
        api.mergeTiles(a, [{ id: d, fields: {} }]);
      }
      if (url.pathname.endsWith('/merge-links')) {
        known = server.pushes.some((p) => p.tile?.some((x) => x.id === d && x.deleted_at));
      }
      return undefined;
    });
    await c.syncNow();
    expect(told.at(-1)).toEqual({ target: a, sources: [d] });
    expect(known).toBe(true);
  });

  it('takes along what a source wrote in the merged tile before the server heard of the merge', async () => {
    const { c, api, a, b, undo } = await merged();
    const at = '2026-12-01T08:00:00.000Z';
    const row = (id: string, occurred_at: string) => ({
      ...{ id, tile_id: b, occurred_at, ended_at: null, tz_offset: 0, note: id, measures: null, source: null },
      ...{ created_at: at, updated_at: '1790000000000-0000-srv', deleted_at: null, device_id: 'srv' },
    });
    api.saveEvent({ tile_id: a, occurred_at: at });
    server.seed({ event: [row('late', '2026-12-02T08:00:00.000Z'), row('twin', at)] });
    await c.mergeLinks(undo.links);
    const notes = (tile: string) => api.listEvents(tile).map((e) => e.note);
    expect(notes(a).sort()).toEqual([null, 'late'].sort());
    // The server knew it all before it moved the links.
    const push = server.pushes.at(-1)!.event!;
    expect(push.map((e) => [e.id, e.tile_id, !!e.deleted_at]).sort()).toEqual([
      ['late', a, false],
      ['twin', b, true],
    ]);
    const last = (x: string) => server.calls.map((k) => k.startsWith(x)).lastIndexOf(true);
    expect(last('POST /api/v1/changes')).toBeLessThan(last('POST /api/v1/tiles/merge-links'));
    await c.undoMerge(undo);
    expect(notes(a)).toEqual([null]);
    expect(notes(b).sort()).toEqual(['late', 'twin']);
  });

  it('undoes a merge at once while a sync is stuck, then puts the links back', async () => {
    const { c, api, a, b, undo } = await merged();
    let release = () => {};
    const stuck = new Promise<void>((ok) => (release = ok));
    let asked = false;
    server.handlers.unshift(async ({ url }) => {
      if (url.pathname.endsWith('/merge-links')) {
        asked = true;
        await stuck;
      }
      return undefined;
    });
    void c.mergeLinks(undo.links);
    await vi.waitFor(() => expect(asked).toBe(true));
    const undone = c.undoMerge(undo);
    await vi.waitFor(() => expect(api.getTile(b)?.deleted_at).toBeNull());
    release();
    await undone;
    expect(told.at(-1)).toEqual({ target: a, moves: answer.moves });
  });

  it('tries again when the server fails', async () => {
    const { c, undo } = await merged();
    status = 500;
    await expect(c.mergeLinks(undo.links)).resolves.toBe('later');
    expect(c.sync.status).toBe('error');
    status = 200;
    await c.syncNow();
    expect(told).toHaveLength(2);
    expect(c.sync.status).toBe('idle');
  });

  it('does not wait for a file that cannot be sent', async () => {
    const { c, a, undo } = await merged();
    const e = await c.db.write('saveEvent', { tile_id: a });
    await c.db.write('addAttachment', e.id, { name: 'f.gpx', mime: 'text/xml', bytes: new Uint8Array(3) });
    server.refuseBlobs = 500;
    await expect(c.mergeLinks(undo.links)).resolves.toEqual(answer);
    expect(c.sync.status).toBe('error');
  });

  it('gives up when the kept tile is gone, and says nothing of a merge undone in time', async () => {
    const first = await merged();
    status = 400;
    await expect(first.c.mergeLinks(first.undo.links)).resolves.toBeNull();
    expect(first.api.pendingLinks()).toEqual([]);
    const { c, undo } = await merged();
    await c.undoMerge(undo);
    await c.syncNow();
    expect(told).toEqual([]);
  });
});

describe('startSync', () => {
  it('stays solo without a LifeLog server', async () => {
    const m = await load();
    server.health = null;
    await m.startSync();
    expect(m.sync.mode).toBe('solo');
    expect(m.sync.checked).toBe(true);

    server.handlers.push(({ url }) =>
      url.pathname === '/api/v1/health' ? json({ name: 'something-else' }) : undefined,
    );
    await m.startSync();
    expect(m.sync.mode).toBe('solo');
  });

  it('stays solo offline when never signed in', async () => {
    const m = await load();
    server.handlers.push(() => Promise.reject(new TypeError('Failed to fetch')));
    await m.startSync();
    expect(m.sync.mode).toBe('solo');
    expect(m.sync.checked).toBe(true);
  });

  it('keeps the account offline when it was signed in', async () => {
    const m = await load();
    await m.db.call('setSyncState', { cursor: 3, pushedHlc: '', lastSyncAt: '2026-11-01T10:00:00.000Z', userId: 'u1' });
    server.handlers.push(() => Promise.reject(new TypeError('Failed to fetch')));
    await m.startSync();
    expect(m.sync.mode).toBe('server');
    expect(m.sync.user).toEqual({ id: 'u1', display_name: null });
    expect(m.sync.lastSyncAt).toBe('2026-11-01T10:00:00.000Z');
  });

  it('stays in server mode when a proxy answers for a stopped server', async () => {
    const m = await load();
    m.sync.mode = 'server';
    m.sync.user = { id: 'u1', display_name: 'Alex' };
    await m.syncNow();
    server.handlers.push(() => new Response(null, { status: 502 }));
    Object.assign(m.sync, { mode: 'solo', user: null });
    await m.startSync();
    expect(m.sync).toMatchObject({ mode: 'server', user: { id: 'u1' } });
  });

  it('detects the server, loads the account and syncs on changes, online and focus', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval'] });
    const m = await load();
    await m.startSync();
    expect(m.sync.mode).toBe('server');
    expect(m.sync.health?.name).toBe('lifelog');
    expect(m.sync.user?.id).toBe('u1');
    await vi.waitFor(() => expect(m.sync.lastSyncAt).not.toBeNull());

    // Tabs of earlier tests listen to the same window: count new pulls, not exact ones.
    const pulls = () => server.calls.filter((c) => c.startsWith('GET /api/v1/changes')).length;
    let last = pulls();
    const pulledAgain = async () => {
      await vi.waitFor(() => expect(pulls()).toBeGreaterThan(last));
      last = pulls();
    };

    // A local change syncs after a short delay; a remote one does not.
    m.db.changed(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(pulls()).toBe(last);
    m.db.changed();
    await vi.advanceTimersByTimeAsync(2000);
    await pulledAgain();

    window.dispatchEvent(new Event('offline'));
    expect(m.sync.online).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(m.sync.online).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    await pulledAgain();

    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(300);
    await pulledAgain();

    // And every 5 minutes.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await pulledAgain();
  });

  it('carries on offline when the account cannot be loaded', async () => {
    const m = await load();
    server.handlers.push(({ url }) =>
      url.pathname === '/api/v1/me' ? Promise.reject(new TypeError('Failed to fetch')) : undefined,
    );
    await m.startSync();
    expect(m.sync.mode).toBe('server');
    expect(m.sync.user).toBeNull();
  });
});

describe('attached files', () => {
  async function signedIn() {
    const m = await load();
    m.sync.mode = 'server';
    m.sync.user = { id: 'u1', display_name: 'Alex' };
    return m;
  }
  const file = (n: number, size = 3) => ({
    name: `f${n}.gpx`,
    mime: 'application/gpx+xml',
    bytes: new Uint8Array(size).fill(n),
  });

  async function arrange(m: Awaited<ReturnType<typeof load>>, files: ReturnType<typeof file>[]) {
    const t = await m.db.write('saveTile', { ...tile }, []);
    const e = await m.db.write('saveEvent', { tile_id: t.id });
    const rows = [];
    for (const f of files) rows.push(await m.db.write('addAttachment', e.id, f));
    return { t, e, rows };
  }

  it('sends the rows after the entries, then the contents once', async () => {
    const m = await signedIn();
    const { rows } = await arrange(m, [file(1), file(2)]);
    await m.syncNow();
    expect(server.pushes[0].attachment).toHaveLength(2);
    expect(server.blobs.size).toBe(2);
    expect(server.calls.filter((c) => c.startsWith('PUT /api/v1/blobs/'))).toHaveLength(2);
    expect(await m.db.call('pendingUploads')).toEqual([]);
    // Nothing more to send the second time.
    await m.syncNow();
    expect(server.calls.filter((c) => c.startsWith('PUT '))).toHaveLength(2);
    expect(rows).toHaveLength(2);
  });

  it('skips what the server has no room for, and says so', async () => {
    const m = await signedIn();
    server.room = { max: 5, max_file: 25 * 1024 * 1024 };
    await arrange(m, [file(1, 3), file(2, 3)]);
    await m.syncNow();
    expect(server.blobs.size).toBe(1);
    expect(m.sync.skippedFiles).toBe(1);
    expect(m.sync.status).toBe('idle');
    expect(await m.db.call('pendingUploads')).toHaveLength(1);
  });

  it('skips a file the server refuses (too big or room filled meanwhile)', async () => {
    const m = await signedIn();
    server.room = { max: 0, max_file: 2 };
    await arrange(m, [file(1, 3)]);
    await m.syncNow();
    expect(m.sync.skippedFiles).toBe(1);
    server.room = { max: 0, max_file: 25 * 1024 * 1024 };
    server.refuseBlobs = 507;
    await m.syncNow();
    expect(m.sync.skippedFiles).toBe(1);
    expect(server.blobs.size).toBe(0);
    server.refuseBlobs = 500;
    await m.syncNow();
    expect(m.sync.status).toBe('error');
  });

  it('keeps going when a content is no longer on the device', async () => {
    const m = await signedIn();
    const api = await rawApi();
    await arrange(m, [file(1)]);
    // The blob is gone from the store, the row is not.
    vi.spyOn(api, 'readBlob').mockResolvedValue(null);
    await m.syncNow();
    expect(server.blobs.size).toBe(0);
    expect(m.sync.status).toBe('idle');
  });

  it('reads a content this device never held from the server', async () => {
    const m = await signedIn();
    const { rows } = await arrange(m, [file(7)]);
    await m.syncNow();
    const bytes = server.blobs.get(rows[0].sha256)!;
    expect(await m.fetchFile(rows[0].sha256)).toEqual(new Uint8Array(bytes));
    // Nobody has it, which is not the same as a server that gives no answer.
    expect(await m.fetchFile('0'.repeat(64))).toBe('gone');
    server.handlers.push(() => new Response(null, { status: 502 }));
    expect(await m.fetchFile(rows[0].sha256)).toBe('away');
    server.handlers.length = 0;
    server.handlers.push(() => {
      throw new Error('offline');
    });
    expect(await m.fetchFile(rows[0].sha256)).toBe('away');
    m.sync.user = null;
    expect(await m.fetchFile(rows[0].sha256)).toBe('away');
    m.sync.mode = 'solo';
    expect(await m.fetchFile(rows[0].sha256)).toBe('gone');
  });
});
