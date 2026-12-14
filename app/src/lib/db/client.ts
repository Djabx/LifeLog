import type { Api } from './api';
import { errorText } from '../errors';
import { t } from '../i18n/index.svelte';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** RPC client to the database worker. */
class DbClient {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private next = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(remote: boolean) => void>();
  /** Called when another tab has taken the database (this tab can no longer use it). */
  onDisplaced: () => void = () => {};

  constructor() {
    // Firefox keeps the previous page in its cache (bfcache) when you leave it, for example to
    // sign in through SSO: its worker would keep the database locked and the return page could not
    // open it again (NoModificationAllowedError). So the worker is stopped when leaving the page,
    // and the page reloads if the browser brings it back from the cache.
    addEventListener('pagehide', () => this.worker.terminate());
    addEventListener('pageshow', (e: PageTransitionEvent) => e.persisted && location.reload());
    this.worker.onmessage = (msg: MessageEvent<{ id: number; result?: unknown; error?: string; event?: string }>) => {
      if (msg.data.event === 'displaced') return this.onDisplaced();
      const p = this.pending.get(msg.data.id);
      if (!p) return;
      this.pending.delete(msg.data.id);
      if (msg.data.error !== undefined) p.reject(new Error(errorText(msg.data.error, t)));
      else p.resolve(msg.data.result);
    };
  }

  call<M extends keyof Api>(method: M, ...args: Parameters<Api[M]>): Promise<ReturnType<Api[M]>> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, method, args });
    });
  }

  /** Call that modifies data: notifies subscribers (UI, sync). */
  async write<M extends keyof Api>(method: M, ...args: Parameters<Api[M]>): Promise<ReturnType<Api[M]>> {
    const r = await this.call(method, ...args);
    this.changed();
    return r;
  }

  /** `remote`: changes that came from sync (no new sync, no toast). */
  changed(remote = false) {
    for (const l of this.listeners) l(remote);
  }

  subscribe(fn: (remote: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const db = new DbClient();
