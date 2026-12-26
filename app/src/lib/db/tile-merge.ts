/** Merging tiles: the events of the sources move to the kept tile (events at the same moment are not doubled), and the merge can be undone. */
import { unitFactor } from '../domain/units';
import type { MergePreviewSource, MergeResult, MergeSource } from '../domain/merge';
import { uuidv7 } from './ids';
import { nowIso, MERGE_META, ON_MERGE, sameMoment } from './common';
import type { Row } from '../types';
import type { Store } from './store';
import { forgetLinks, isLive, keptTile, noteLinks, readNotes, type FieldMoves } from './pending-links';

export function liveEvents(store: Store, tileId: string): Row[] {
  return store.sql.all<Row>('SELECT * FROM event WHERE tile_id = ? AND deleted_at IS NULL', [tileId]);
}

/** What merging `sourceIds` into `targetId` would do, for the preview. Nothing is written. */
export function previewMerge(store: Store, targetId: string, sourceIds: string[]): MergePreviewSource[] {
  const seen = new Set(store.liveEvents(targetId).map(sameMoment));
  return sourceIds.map((id) => {
    const rows = store.liveEvents(id);
    let duplicates = 0;
    for (const r of rows) {
      const k = sameMoment(r);
      if (seen.has(k)) duplicates++;
      else seen.add(k);
    }
    return { id, name: store.getTile(id)?.name ?? '', entries: rows.length, duplicates };
  });
}

/**
 * Moves the live events of a tile to another one, their measures as `how` says. `seen`: the moments the other tile has,
 * completed on the way. Gives the events as they were: those that moved, and those left because the moment is taken.
 */
function moveEvents(store: Store, source: string, target: string, how: FieldMoves, seen: Set<string>) {
  const moved: Row[] = [];
  const duplicates: Row[] = [];
  for (const e of store.liveEvents(source)) {
    const k = sameMoment(e);
    if (seen.has(k)) {
      duplicates.push(e);
      continue;
    }
    seen.add(k);
    moved.push(e);
    const old = e.measures ? (JSON.parse(String(e.measures)) as Record<string, number>) : null;
    let next: Record<string, number> | null = null;
    if (old) {
      for (const [fid, v] of Object.entries(old)) {
        const { to, factor } = how[fid] ?? { to: null, factor: 1 };
        if (to) (next ??= {})[to] = Math.round(v * factor * 1e6) / 1e6;
      }
    }
    store.upsert('event', store.stamp(e, { tile_id: target, measures: next ? JSON.stringify(next) : null }));
  }
  return { moved, duplicates };
}

/**
 * Moves the events that reached a merged tile after its merge: a source went on filling it until the server hears of
 * the merge. Gives them as they were, by the id of the merge's note, so that an undo takes them back too.
 */
export function moveLateEvents(store: Store): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  store.tx(() => {
    const notes = readNotes(store);
    for (const [i, note] of notes.entries()) {
      // In the trash (the events wait for it to be restored) or erased for good since: there is nowhere to go.
      if (!isLive(store, keptTile(store, notes, i))) continue;
      for (const source of note.sources) {
        // Brought back from the trash: its events are its own again.
        if (isLive(store, source) || !store.liveEvents(source).length) continue;
        const seen = new Set(store.liveEvents(note.target).map(sameMoment));
        const { moved, duplicates } = moveEvents(store, source, note.target, note.fields[source] ?? {}, seen);
        // Set aside with their tile, like those of the merge.
        const [tile] = store.sql.all<Row>('SELECT deleted_at FROM tile WHERE id = ?', [source]);
        for (const e of duplicates) store.upsert('event', store.stamp(e, { deleted_at: tile?.deleted_at ?? nowIso() }));
        (out[note.id] ??= []).push(...moved, ...duplicates);
      }
    }
  });
  return out;
}

/**
 * Makes `targetId` hold the entries of the other tiles, which go to the trash (and come back
 * with `undoMerge`). Values follow `sources[].fields`; an entry the target already has at the same
 * moment stays behind, in the source's trash. Import rules that fed a source feed the target from
 * now on, so the next import lands there.
 */
export function mergeTiles(store: Store, targetId: string, sources: MergeSource[]): MergeResult {
  const target = store.liveTile(targetId);
  const ids = sources.map((s) => s.id).filter((id) => id !== targetId);
  const undoEvents: Row[] = [];
  const addedFields: string[] = [];
  let moved = 0;
  let duplicates = 0;
  let links: string | null = null;
  const fields: Record<string, FieldMoves> = {};
  const metaBefore = Object.fromEntries(MERGE_META.map((k) => [k, store.getMeta(k)]));
  store.tx(() => {
    const seen = new Set(store.liveEvents(targetId).map(sameMoment));
    const targetFields = store.listFields(targetId);
    let order = targetFields.reduce((m, f) => Math.max(m, f.sort_order), 0);
    const mapping = new Map<string, Record<string, string | null>>();
    for (const src of sources) {
      if (!ids.includes(src.id)) continue;
      const dest: Record<string, string | null> = {};
      for (const f of store.listFields(src.id)) {
        const want = src.fields[f.id] === undefined ? 'new' : src.fields[f.id];
        if (want === 'new') {
          order += 1;
          const nf = {
            id: uuidv7(),
            tile_id: targetId,
            name: f.name,
            unit: f.unit,
            sort_order: order,
            created_at: nowIso(),
            updated_at: store.hlc.now(),
            deleted_at: null,
            device_id: store.deviceId,
          };
          store.upsert('tile_field', nf as unknown as Row);
          addedFields.push(nf.id);
          dest[f.id] = nf.id;
        } else {
          dest[f.id] = want !== null && store.listFields(targetId).some((x) => x.id === want) ? want : null;
        }
      }
      mapping.set(src.id, dest);
      // Values follow their unit: metres mapped to kilometres are divided by 1000.
      const how: FieldMoves = {};
      const targetNow = store.listFields(targetId);
      for (const f of store.listFields(src.id)) {
        const to = dest[f.id] ? targetNow.find((x) => x.id === dest[f.id]) : null;
        how[f.id] = { to: dest[f.id], factor: (to && unitFactor(f.unit, to.unit)) || 1 };
      }
      fields[src.id] = how;
      const went = moveEvents(store, src.id, targetId, how, seen);
      undoEvents.push(...went.moved);
      moved += went.moved.length;
      duplicates += went.duplicates.length;
    }
    for (const onMerge of ON_MERGE) onMerge(store, targetId, mapping);
    store.deleteTiles(ids);
    links = noteLinks(store, targetId, ids, fields);
  });
  return {
    moved,
    duplicates,
    undo: { target: targetId, sources: ids, events: undoEvents, addedFields, meta: metaBefore, links },
  };
}

/** Puts the entries, the tiles and what connectors remember (import rules) back as they were before the merge. */
export function undoMerge(store: Store, undo: MergeResult['undo']): void {
  store.tx(() => {
    for (const e of undo.events as Row[]) {
      store.upsert('event', store.stamp(e));
    }
    for (const id of undo.addedFields) {
      const [f] = store.sql.all<Row>('SELECT * FROM tile_field WHERE id = ?', [id]);
      if (f) store.upsert('tile_field', store.stamp(f, { deleted_at: nowIso() }));
    }
    store.restoreTiles(undo.sources);
    if (undo.links) forgetLinks(store, undo.links);
    for (const [key, value] of Object.entries(undo.meta)) {
      // A key the merge itself created is emptied: what it says is no longer true.
      if (value !== null || store.getMeta(key) !== null) store.setMeta(key, value ?? '');
    }
  });
}
