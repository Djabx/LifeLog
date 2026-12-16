/**
 * A fake LifeLog server behind `fetch`, for the sync client and the screens that talk to it.
 *
 * Changes follow the server's protocol: pushed rows are appended to a log, and a pull returns the
 * rows after a cursor (the log index), `limit` at a time.
 */
import { vi } from 'vitest';
import type { ChangeSet, Row } from '../lib/types';
import type { Health, Identity } from '../lib/sync/sync.svelte';

type Table = keyof ChangeSet;
type Handler = (req: {
  method: string;
  url: URL;
  body: unknown;
}) => Response | undefined | Promise<Response | undefined>;

export const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export function health(over: Partial<Health['auth']> = {}): Health {
  return {
    name: 'lifelog',
    version: '0.4.1',
    auth: {
      registration: true,
      passkey: true,
      passkey_registration: true,
      oidc: [{ id: 'authelia', name: 'Authelia' }],
      ...over,
    },
  };
}

export class FakeServer {
  log: [Table, Row][] = [];
  /** Signed-in user, or null for 401. */
  user: { id: string; display_name: string | null } | null = { id: 'u1', display_name: 'Alex' };
  identities: Identity[] = [];
  health: Health | null = health();
  /** Bodies of the POST /api/v1/changes requests. */
  pushes: ChangeSet[] = [];
  /** Every request, as "METHOD /path?query". */
  calls: string[] = [];
  /** Contents received (PUT) or served (GET), by SHA-256. */
  blobs = new Map<string, Uint8Array>();
  /** What `GET /api/v1/blobs` says about room (max 0 = unlimited). */
  room = { max: 0, max_file: 25 * 1024 * 1024 };
  /** Status to answer to the next blob uploads, instead of storing them. */
  refuseBlobs: number | null = null;
  /** Checked before the built-in routes: return a Response to answer instead. */
  handlers: Handler[] = [];

  /** Adds rows as if another device had pushed them. */
  seed(changes: Partial<ChangeSet>) {
    for (const t of ['purge', 'tile', 'tile_field', 'event', 'attachment', 'source_look', 'tag_order'] as const)
      for (const r of changes[t] ?? []) this.log.push([t, r]);
  }

  install() {
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), 'http://localhost');
      const method = (init.method ?? 'GET').toUpperCase();
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      this.calls.push(`${method} ${url.pathname}${url.search}`);
      for (const h of this.handlers) {
        const r = await h({ method, url, body });
        if (r) return r;
      }
      return this.route(method, url, body);
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  private route(method: string, url: URL, body: unknown): Response {
    const path = url.pathname;
    if (path === '/api/v1/health') return this.health ? json(this.health) : new Response('not found', { status: 404 });
    if (!this.user) return json({ error: 'not signed in' }, 401);
    if (path === '/api/v1/me') return json({ user: this.user, identities: this.identities });
    if (path === '/api/v1/changes' && method === 'POST') {
      const changes = (body as { changes: ChangeSet }).changes;
      this.pushes.push(changes);
      this.seed(changes);
      return json({ ok: true });
    }
    if (path === '/api/v1/changes') {
      const since = Number(url.searchParams.get('since') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      const slice = this.log.slice(since, since + limit);
      const changes: ChangeSet = {
        tile: [],
        tile_field: [],
        event: [],
        purge: [],
        attachment: [],
        source_look: [],
        tag_order: [],
      };
      for (const [t, r] of slice) changes[t]!.push(r);
      const cursor = since + slice.length;
      return json({ changes, cursor, has_more: cursor < this.log.length });
    }
    if (path === '/api/v1/blobs') {
      const used = [...this.blobs.values()].reduce((n, b) => n + b.length, 0);
      return json({ used, ...this.room });
    }
    if (path.startsWith('/api/v1/blobs/')) {
      const sha = path.slice('/api/v1/blobs/'.length);
      if (method === 'PUT') {
        if (this.refuseBlobs) return json({ error: 'refused' }, this.refuseBlobs);
        this.blobs.set(sha, new Uint8Array(body as Uint8Array));
        return new Response(null, { status: 201 });
      }
      const found = this.blobs.get(sha);
      return found ? new Response(found.slice()) : json({ error: 'introuvable' }, 404);
    }
    if (path === '/auth/logout') return json(null, 204);
    return json({ error: `no route for ${method} ${path}` }, 404);
  }
}
