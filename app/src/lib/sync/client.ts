import { db } from '../db/client';
import { app } from '../state.svelte';
import { sync, type Health } from './sync.svelte';
import * as webauthn from './webauthn';
import { SYNCED_TABLES } from '../db/schema';
import type { ChangeSet, Row } from '../types';
import type { MergeUndo } from '../domain/merge';
import type { SyncState } from '../db/api';
import { describeError } from '../server-errors';

declare const __LIFELOG_MODE__: 'solo' | 'auto';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const res = await fetch(path, { ...init, body, headers, credentials: 'same-origin' });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = describeError(body.code, body.args, body.error ?? msg);
    } catch {
      /* body is not JSON */
    }
    throw new HttpError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------- account ----------

export async function loadMe(): Promise<void> {
  try {
    const me = await api<{ user: { id: string; display_name: string | null }; identities: typeof sync.identities }>(
      '/api/v1/me',
    );
    sync.user = me.user;
    sync.identities = me.identities;
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      sync.user = null;
      sync.identities = [];
    } else throw e;
  }
}

export async function passkeyLogin(): Promise<void> {
  const { key, options } = await api<{ key: string; options: unknown }>('/auth/passkey/login/start', {
    method: 'POST',
  });
  const credential = await webauthn.get(options);
  await api('/auth/passkey/login/finish', { method: 'POST', json: { key, credential } });
  await afterLogin();
}

/** Creates an account (signed out) or adds a passkey to the current account (signed in). */
export async function passkeyRegister(displayName?: string, label?: string): Promise<void> {
  const { key, options } = await api<{ key: string; options: unknown }>('/auth/passkey/register/start', {
    method: 'POST',
    json: { display_name: displayName || null },
  });
  const credential = await webauthn.create(options);
  await api('/auth/passkey/register/finish', { method: 'POST', json: { key, credential, label: label || null } });
  await afterLogin();
}

export async function logout(): Promise<void> {
  await api('/auth/logout', { method: 'POST' });
  sync.user = null;
  sync.identities = [];
}

async function afterLogin() {
  await loadMe();
  if (sync.user) void syncNow();
}

// ---------- sync ----------

const PUSH_CHUNK = 2000;
let running: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** The tables of a page in the order the server applies them: attachments after their entries. */
function inOrder(c: ChangeSet): ChangeSet {
  const out = {} as Required<ChangeSet>;
  for (const t of SYNCED_TABLES) out[t] = c[t] ?? [];
  return out;
}

/** Pulls the server's changes from `st.cursor` on, page by page. True if anything changed here. */
async function pull(st: SyncState, fill?: string[]): Promise<boolean> {
  let changed = false;
  for (;;) {
    const r = await api<{ changes: ChangeSet; cursor: number; has_more: boolean }>(
      `/api/v1/changes?since=${st.cursor}&limit=1000`,
    );
    const sum = await db.call('merge', r.changes, fill);
    // An erasure alone (emptied trash on another device) changes what the screens show too.
    if (sum.inserted + sum.updated + (sum.byTable.purge?.inserted ?? 0) > 0) changed = true;
    st.cursor = r.cursor;
    await db.call('setSyncState', st);
    if (!r.has_more) return changed;
  }
}

/** Sends the local changes made since the last push. */
async function push(st: SyncState): Promise<void> {
  for (;;) {
    const page = await db.call('changesPage', st.pushedHlc, PUSH_CHUNK);
    if (page.upTo <= st.pushedHlc) break;
    await api('/api/v1/changes', { method: 'POST', json: { changes: inOrder(page.changes) } });
    st.pushedHlc = page.upTo;
    await db.call('setSyncState', st);
    if (!page.more) break;
  }
}

async function syncOnce(): Promise<void> {
  const user = sync.user;
  if (!user) return;
  let st = await db.call('getSyncState');
  if (st.userId !== user.id) st = { cursor: 0, pushedHlc: '', lastSyncAt: null, userId: user.id };

  let changed = false;
  // 0. The app added columns since the last sync: fetch the server's values for them first, so
  //    that no push sends them empty over what other devices wrote (ADR 0001).
  const fill = await db.call('refill');
  if (fill.length) {
    st.cursor = 0;
    if (await pull(st, fill)) changed = true;
    await db.call('setRefill', []);
  }

  // 1. Push local changes, one page at a time: neither the worker nor the page ever holds
  //    every change at once (a first sign-in pushes the whole database), and a push cut short
  //    resumes after the last page sent.
  await push(st);

  // 2. Pull remote changes.
  if (await pull(st)) changed = true;
  // 3. The links of merged tiles, now that the server knows the merge. Before the files: one that cannot be
  //    sent must not hold them.
  if (await carryLinks(st)) changed = true;
  await uploadFiles();
  st.lastSyncAt = new Date().toISOString();
  await db.call('setSyncState', st);
  sync.lastSyncAt = st.lastSyncAt;
  if (changed) db.changed(true);
}

/** Sends the contents of the attached files the server has not got yet, within its room. */
async function uploadFiles(): Promise<void> {
  const pending = await db.call('pendingUploads');
  sync.skippedFiles = 0;
  if (!pending.length) return;
  const room = await api<{ used: number; max: number; max_file: number }>('/api/v1/blobs');
  let used = room.used;
  for (const p of pending) {
    if (p.size > room.max_file || (room.max > 0 && used + p.size > room.max)) {
      sync.skippedFiles++;
      continue;
    }
    const bytes = await db.call('readBlob', p.sha256);
    if (!bytes) continue; // the content is not on this device any more: nothing to send
    const res = await fetch(`/api/v1/blobs/${p.sha256}`, {
      method: 'PUT',
      body: bytes as unknown as BodyInit,
      credentials: 'same-origin',
    });
    if (res.status === 413 || res.status === 507) {
      sync.skippedFiles++;
      continue;
    }
    if (!res.ok) throw new HttpError(res.status, res.statusText);
    used += p.size;
    await db.call('markUploaded', p.sha256);
  }
}

/**
 * A file's content from the server, for one this device never held. `gone`: nobody has it;
 * `away`: the server did not give an answer (offline, an error, signed out), so it may still have it.
 */
export async function fetchFile(sha256: string): Promise<Uint8Array | 'gone' | 'away'> {
  if (sync.mode !== 'server') return 'gone';
  if (!sync.user) return 'away';
  try {
    const res = await fetch(`/api/v1/blobs/${sha256}`, { credentials: 'same-origin' });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    return res.status === 404 ? 'gone' : 'away';
  } catch {
    return 'away';
  }
}

export interface MergedLinks {
  moved: number;
  duplicates: number;
  skipped: number;
  /** What moved, to put it back when the merge is undone. */
  moves: { table: string; col: string; id: string; from: string }[];
}

/** What the server answered for each merge told since the app was opened, by the id of its note. */
const carried = new Map<string, MergedLinks>();
/** Events that followed a merge after it was made, as they were, by the id of its note. */
const late = new Map<string, Row[]>();

/**
 * Tells the server which tiles were merged, so that the sources that fed them (accounts, calendars, Lichess…) feed
 * the kept one. Only once the merge itself is pushed: events that the server still sees in a merged tile would be
 * read again into the kept one, with those that were deleted there. For the same reason the events that a source wrote
 * in a merged tile meanwhile, which the pull just brought, are moved first. True if there were some.
 */
async function carryLinks(st: SyncState): Promise<boolean> {
  const moved = Object.entries(await db.call('moveLateEvents'));
  for (const [id, events] of moved) late.set(id, [...(late.get(id) ?? []), ...events]);
  const notes = await db.call('pendingLinks');
  // One of them may have been made since the push, and events may have moved. A merge made from here on waits for the next round.
  if (notes.length) await push(st);
  for (const { id, target, sources } of notes) {
    // Undone meanwhile.
    if (!(await db.call('pendingLinks')).some((p) => p.id === id)) continue;
    try {
      const l = await api<MergedLinks>('/api/v1/tiles/merge-links', { method: 'POST', json: { target, sources } });
      carried.set(id, l);
    } catch (e) {
      // The kept tile is gone since: there is nothing to feed. Anything else is tried again at the next sync.
      if (!(e instanceof HttpError && (e.status === 400 || e.status === 404))) throw e;
    }
    await db.call('forgetLinks', id);
  }
  return moved.length > 0;
}

/**
 * Syncs after a merge and says what became of its links (`links`: the id of its note). `later`: the server could not be
 * told yet, the next sync that works does it. `null` when there is nothing to tell.
 */
export async function mergeLinks(links: string | null): Promise<MergedLinks | 'later' | null> {
  if (!links || sync.mode !== 'server' || !sync.user) return null;
  await syncNow();
  if (carried.has(links)) return carried.get(links)!;
  return (await db.call('pendingLinks')).some((p) => p.id === links) ? 'later' : null;
}

/**
 * Undoes a merge: the tiles and their events, then the links if the server moved them. Rejects when these could not
 * go back.
 */
export async function undoMerge(undo: MergeUndo): Promise<void> {
  const id = undo.links ?? '';
  const followed = [...(late.get(id) ?? [])];
  await db.write('undoMerge', { ...undo, events: [...undo.events, ...followed] });
  // The server may be hearing of the merge right now, and events may just have followed it.
  await running;
  const rest = (late.get(id) ?? []).slice(followed.length);
  if (rest.length) await db.write('undoMerge', { ...undo, events: rest, addedFields: [], sources: [], meta: {} });
  late.delete(id);
  const moves = carried.get(id)?.moves;
  if (!moves?.length) return;
  await api('/api/v1/tiles/unmerge-links', { method: 'POST', json: { target: undo.target, moves } });
  carried.delete(id);
}

/** Starts a sync (only one at a time; reruns if requested meanwhile). */
export function syncNow(): Promise<void> {
  if (sync.mode !== 'server' || !sync.user || app.displaced) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      sync.status = 'syncing';
      try {
        await syncOnce();
        sync.status = 'idle';
        sync.error = '';
      } catch (e) {
        if (e instanceof HttpError && e.status === 401) {
          sync.user = null;
          sync.status = 'idle';
        } else {
          sync.status = 'error';
          sync.error = e instanceof Error ? e.message : String(e);
        }
        break;
      }
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

function schedule(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), ms);
}

/** Starts syncing if the PWA is served by a LifeLog server. */
export async function startSync(): Promise<void> {
  try {
    await detect();
  } finally {
    sync.checked = true;
  }
}

async function detect(): Promise<void> {
  if (typeof __LIFELOG_MODE__ !== 'undefined' && __LIFELOG_MODE__ === 'solo') return;
  try {
    const res = await fetch('/api/v1/health', { credentials: 'same-origin' });
    // A proxy that answers for a stopped server (502, 503): the same as no answer.
    if (res.status >= 500) throw new HttpError(res.status, res.statusText);
    if (!res.ok) return;
    const health = (await res.json()) as Health;
    if (health.name !== 'lifelog') return;
    sync.health = health;
    sync.mode = 'server';
  } catch {
    // Offline, or the server is down, at startup: we stay in server mode if we already were.
    const st = await db.call('getSyncState');
    if (!st.userId) return;
    sync.mode = 'server';
    sync.user = { id: st.userId, display_name: null };
  }
  const st = await db.call('getSyncState');
  sync.lastSyncAt = st.lastSyncAt;
  try {
    await loadMe();
  } catch {
    /* hors ligne */
  }
  db.subscribe((remote) => {
    if (!remote) schedule();
  });
  window.addEventListener('online', () => {
    sync.online = true;
    schedule(200);
  });
  window.addEventListener('offline', () => (sync.online = false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(200);
  });
  setInterval(() => void syncNow(), 5 * 60_000);
  void syncNow();
}
