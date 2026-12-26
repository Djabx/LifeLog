/**
 * The merges whose links (accounts, calendars… that feed a tile, kept by the server) still have to follow. A merge is
 * done on the device at once, also offline: the server is told after the next sync that works (ADR 0076).
 */
import type { Store } from './store';
import { uuidv7 } from './ids';

const KEY = 'pending_links';

/** Where the measures of a merged tile went: the field of the kept tile (`null`: dropped), and what values are multiplied by. */
export type FieldMoves = Record<string, { to: string | null; factor: number }>;

export interface PendingLinks {
  id: string;
  target: string;
  sources: string[];
}

/** A merge as it was made, with where the measures of each merged tile went. */
interface Note extends PendingLinks {
  fields: Record<string, FieldMoves>;
}

export function readNotes(store: Store): Note[] {
  const raw = store.getMeta(KEY);
  return raw ? (JSON.parse(raw) as Note[]) : [];
}

/** Notes a merge. `null` on a device that never synced: no server knows its tiles, nothing feeds them. */
export function noteLinks(
  store: Store,
  target: string,
  sources: string[],
  fields: Record<string, FieldMoves>,
): string | null {
  if (!sources.length || !store.getMeta('sync_state')) return null;
  const id = uuidv7();
  store.setMeta(KEY, JSON.stringify([...readNotes(store), { id, target, sources, fields }]));
  return id;
}

/** The server was told, or the merge was undone. */
export function forgetLinks(store: Store, id: string): void {
  const all = readNotes(store);
  if (all.some((p) => p.id === id)) store.setMeta(KEY, JSON.stringify(all.filter((p) => p.id !== id)));
}

export const isLive = (store: Store, tile: string) =>
  store.sql.all('SELECT 1 FROM tile WHERE id = ? AND deleted_at IS NULL', [tile]).length > 0;

/** The tile that a noted merge feeds: the kept one, or the last one when that was merged in its turn since. */
export function keptTile(store: Store, notes: Note[], i: number): string {
  let target = notes[i].target;
  for (const later of notes.slice(i + 1)) {
    if (later.sources.includes(target) && !isLive(store, target)) target = later.target;
  }
  return target;
}

/** What to tell the server, oldest merge first. A merge whose kept tile is in the trash waits: it may be restored. */
export function pendingLinks(store: Store): PendingLinks[] {
  const live = (id: string) => isLive(store, id);
  const all = readNotes(store);
  const out: PendingLinks[] = [];
  all.forEach((p, i) => {
    // A tile brought back from the trash meanwhile keeps its links.
    const sources = p.sources.filter((s) => !live(s));
    if (!sources.length) return forgetLinks(store, p.id);
    const target = keptTile(store, all, i);
    if (!live(target) && store.sql.all('SELECT 1 FROM tile WHERE id = ?', [target]).length) return;
    out.push({ id: p.id, target, sources });
  });
  return out;
}
