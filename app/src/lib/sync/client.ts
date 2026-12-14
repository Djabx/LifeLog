import { db } from '../db/client';
import { app } from '../state.svelte';
import { sync, type Health } from './sync.svelte';
import * as webauthn from './webauthn';
import type { ChangeSet, Row } from '../types';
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

function splitChunks(c: ChangeSet): ChangeSet[] {
  type Key = 'purge' | 'tile' | 'tile_field' | 'event' | 'attachment' | 'source_look';
  const rows: [Key, Row][] = [];
  // Attachments last, after the entries they belong to.
  for (const t of ['purge', 'tile', 'tile_field', 'event', 'attachment', 'source_look'] as const)
    for (const r of c[t] ?? []) rows.push([t, r]);
  const out: ChangeSet[] = [];
  for (let i = 0; i < rows.length; i += PUSH_CHUNK) {
    const chunk: Required<ChangeSet> = {
      purge: [],
      tile: [],
      tile_field: [],
      event: [],
      attachment: [],
      source_look: [],
    };
    for (const [t, r] of rows.slice(i, i + PUSH_CHUNK)) chunk[t].push(r);
    out.push(chunk);
  }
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

  // 1. Push local changes.
  const upTo = await db.call('maxHlc');
  if (upTo > st.pushedHlc) {
    const changes = await db.call('changesSince', st.pushedHlc);
    for (const chunk of splitChunks(changes)) {
      await api('/api/v1/changes', { method: 'POST', json: { changes: chunk } });
    }
    st.pushedHlc = upTo;
    await db.call('setSyncState', st);
  }

  // 2. Pull remote changes.
  if (await pull(st)) changed = true;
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

/** A file's content from the server, for one this device never held (null if it cannot be had). */
export async function fetchFile(sha256: string): Promise<Uint8Array | null> {
  if (sync.mode !== 'server' || !sync.user) return null;
  try {
    const res = await fetch(`/api/v1/blobs/${sha256}`, { credentials: 'same-origin' });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export interface MergedLinks {
  moved: number;
  duplicates: number;
  skipped: number;
  /** What moved, to put it back when the merge is undone. */
  moves: { table: string; col: string; id: string; from: string }[];
}

/**
 * After tiles are merged, the sources that fed them (accounts, calendars, Lichess…) feed the one
 * that was kept. The server must know every tile first, so this syncs. `null` without a server.
 */
export async function mergeLinks(target: string, sources: string[]): Promise<MergedLinks | null> {
  if (sync.mode !== 'server' || !sync.user) return null;
  await syncNow();
  return api<MergedLinks>('/api/v1/tiles/merge-links', { method: 'POST', json: { target, sources } });
}

/** Puts the links a merge moved back where they were (the merge was undone). */
export async function unmergeLinks(target: string, moves: MergedLinks['moves']): Promise<void> {
  if (!moves.length || sync.mode !== 'server' || !sync.user) return;
  await api('/api/v1/tiles/unmerge-links', { method: 'POST', json: { target, moves } });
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
    if (!res.ok) return;
    const health = (await res.json()) as Health;
    if (health.name !== 'lifelog') return;
    sync.health = health;
    sync.mode = 'server';
  } catch {
    // Offline at startup: we stay in server mode if we already were.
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
