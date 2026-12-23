/** Events of one fact seen by several sources (`event.same_as`): linking them, and folding the secondaries into their primary when reading (ADR 0002). */
import { toEvent } from './common';
import type { LifeEvent, Row } from '../types';
import type { Store } from './store';

/** What an entry folded into its primary brings to it. */
export interface Folded {
  measures: Record<string, number> | null;
  source: string | null;
}

/**
 * Entries that are the same fact as another one (`event.same_as`), as they read: the secondary
 * entries (live, in the tile of a live primary) are left out and their measures complete the
 * primary one, which also learns their sources (`folded_sources`, for the icons of the journal). The primary wins; a
 * secondary only fills what it lacks, oldest secondary first. Only direct, flat links
 * count: if two devices link in opposite ways (a cycle or a chain), every entry of it stays visible.
 */
export function folding(store: Store, ids?: string[]): { hidden: Set<string>; extra: Map<string, Folded[]> } {
  const hidden = new Set<string>();
  const extra = new Map<string, Folded[]>();
  // Only the links that touch the entries in hand, when they are known: the cost follows them,
  // not every linked entry of the database.
  const only = ids
    ? 'AND (s.id IN (SELECT value FROM json_each(?1)) OR s.same_as IN (SELECT value FROM json_each(?1)))'
    : '';
  const rows = store.sql.all<Row>(
    `SELECT s.id, s.same_as AS root, s.measures, s.source FROM event s
     JOIN event r ON r.id = s.same_as AND r.deleted_at IS NULL AND r.same_as IS NULL AND r.tile_id = s.tile_id
     WHERE s.same_as IS NOT NULL AND s.deleted_at IS NULL ${only} ORDER BY s.occurred_at`,
    ids ? [JSON.stringify(ids)] : [],
  );
  for (const r of rows) {
    hidden.add(String(r.id));
    const list = extra.get(String(r.root)) ?? [];
    list.push({
      measures: r.measures ? JSON.parse(String(r.measures)) : null,
      source: r.source === null ? null : String(r.source),
    });
    extra.set(String(r.root), list);
  }
  return { hidden, extra };
}

/** Folds the entries in hand; `all` when they are every entry (no need to name them). */
export function fold(store: Store, events: LifeEvent[], all = false): LifeEvent[] {
  if (!events.length) return events;
  const { hidden, extra } = store.folding(all ? undefined : events.map((e) => e.id));
  if (!hidden.size) return events;
  const out: LifeEvent[] = [];
  for (const e of events) {
    if (hidden.has(e.id)) continue;
    const more = extra.get(e.id);
    if (more?.length) {
      const merged: Record<string, number> = { ...e.measures };
      for (const { measures } of more)
        for (const [k, v] of Object.entries(measures ?? {})) if (!(k in merged)) merged[k] = v;
      if (Object.keys(merged).length) e.measures = merged;
      e.folded_sources = more.map((m) => m.source);
    }
    out.push(e);
  }
  return out;
}

/** The primary entry an entry points to (itself when it is not a secondary one). */
export function primaryOf(store: Store, id: string): string {
  const [r] = store.sql.all<Row>('SELECT same_as FROM event WHERE id = ?', [id]);
  return r?.same_as ? String(r.same_as) : id;
}

/**
 * Says that `otherId` is the same fact as `primaryId` (two sources saw the same run, say): the
 * other entry is shown through the primary one, whose measures it completes. Both must live in
 * the same tile. Trees stay flat: whatever pointed at `otherId` now points at the primary.
 */
export function linkEvents(store: Store, primaryId: string, otherId: string): void {
  const root = store.primaryOf(primaryId);
  if (root === otherId) throw new Error('An event cannot be the same fact as itself');
  const [p] = store.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [root]);
  const [o] = store.sql.all<Row>('SELECT * FROM event WHERE id = ? AND deleted_at IS NULL', [otherId]);
  if (!p || !o) throw new Error('Event not found');
  if (p.tile_id !== o.tile_id) throw new Error('Both events must be in the same tile');
  for (const c of store.sql.all<Row>('SELECT * FROM event WHERE same_as = ?', [otherId]))
    store.upsert('event', store.stamp(c, { same_as: root }));
  store.upsert('event', store.stamp(o, { same_as: root }));
}

/** Makes an entry its own fact again. */
export function unlinkEvent(store: Store, id: string): void {
  const [r] = store.sql.all<Row>('SELECT * FROM event WHERE id = ? AND same_as IS NOT NULL', [id]);
  if (r) store.upsert('event', store.stamp(r, { same_as: null }));
}

/** The live entries shown through `id` (its secondary ones), oldest first. */
export function linkedEvents(store: Store, id: string): LifeEvent[] {
  return store.sql
    .all<Row>('SELECT * FROM event WHERE same_as = ? AND deleted_at IS NULL ORDER BY occurred_at', [id])
    .map(toEvent);
}

/** Live entries of the same tile close in time to `id` that could be the same fact. */
export function linkCandidates(store: Store, id: string, withinMs = 6 * 3600_000): LifeEvent[] {
  const e = store.getEvent(id);
  if (!e || e.deleted_at || e.same_as) return [];
  const at = Date.parse(e.occurred_at);
  const from = new Date(at - withinMs).toISOString();
  const to = new Date(at + withinMs).toISOString();
  return store.sql
    .all<Row>(
      `SELECT * FROM event WHERE tile_id = ? AND id <> ? AND deleted_at IS NULL AND same_as IS NULL
       AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at`,
      [e.tile_id, id, from, to],
    )
    .map(toEvent);
}
