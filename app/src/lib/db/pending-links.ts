/**
 * The merges whose links (accounts, calendars… that feed a tile, kept by the server) still have to follow. A merge is
 * done on the device at once, also offline: the server is told after the next sync that works (ADR 0076).
 */
import type { Store } from './store';
import { uuidv7 } from './ids';

const KEY = 'pending_links';

export interface PendingLinks {
  id: string;
  target: string;
  sources: string[];
}

function read(store: Store): PendingLinks[] {
  const raw = store.getMeta(KEY);
  return raw ? (JSON.parse(raw) as PendingLinks[]) : [];
}

/** Notes a merge. `null` on a device that never synced: no server knows its tiles, nothing feeds them. */
export function noteLinks(store: Store, target: string, sources: string[]): string | null {
  if (!sources.length || !store.getMeta('sync_state')) return null;
  const id = uuidv7();
  store.setMeta(KEY, JSON.stringify([...read(store), { id, target, sources }]));
  return id;
}

/** The server was told, or the merge was undone. */
export function forgetLinks(store: Store, id: string): void {
  const all = read(store);
  if (all.some((p) => p.id === id)) store.setMeta(KEY, JSON.stringify(all.filter((p) => p.id !== id)));
}

/** What to tell the server, oldest merge first. A merge whose kept tile is in the trash waits: it may be restored. */
export function pendingLinks(store: Store): PendingLinks[] {
  const live = (id: string) => store.sql.all('SELECT 1 FROM tile WHERE id = ? AND deleted_at IS NULL', [id]).length > 0;
  const all = read(store);
  const out: PendingLinks[] = [];
  all.forEach((p, i) => {
    // A tile brought back from the trash meanwhile keeps its links.
    const sources = p.sources.filter((s) => !live(s));
    if (!sources.length) return forgetLinks(store, p.id);
    // The kept tile may have been merged in its turn since.
    let target = p.target;
    for (const later of all.slice(i + 1)) if (later.sources.includes(target) && !live(target)) target = later.target;
    if (!live(target) && store.sql.all('SELECT 1 FROM tile WHERE id = ?', [target]).length) return;
    out.push({ id: p.id, target, sources });
  });
  return out;
}
