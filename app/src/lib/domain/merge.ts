/** Merging tiles: how the measures of a tile that goes away land in the one that stays. */
import type { TileField } from '../types';
import { unitFactor } from './units';

/** Where a measure of a merged tile goes: a measure of the target, a new one, or nowhere. */
export type FieldTarget = string | 'new' | null;

export interface MergeSource {
  id: string;
  /** Source measure id → destination. A measure left out is kept as a new one. */
  fields: Record<string, FieldTarget>;
}

const norm = (s: string | null) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/**
 * A first guess for each measure of the source: the target measure with the same name and unit,
 * else the same name, else the only one with the same unit. Each target measure is taken once.
 * Nothing found: a new measure is added to the target, so no value is lost.
 */
export function suggestMapping(source: TileField[], target: TileField[]): Record<string, FieldTarget> {
  const free = [...target];
  const out: Record<string, FieldTarget> = {};
  const take = (f: TileField, ok: (t: TileField) => boolean): boolean => {
    const matches = free.filter(ok);
    if (!matches.length) return false;
    out[f.id] = matches[0].id;
    free.splice(free.indexOf(matches[0]), 1);
    return true;
  };
  const rest: TileField[] = [];
  for (const f of source)
    if (!take(f, (t) => norm(t.name) === norm(f.name) && norm(t.unit) === norm(f.unit))) rest.push(f);
  const rest2: TileField[] = [];
  for (const f of rest) if (!take(f, (t) => norm(t.name) === norm(f.name))) rest2.push(f);
  for (const f of rest2) {
    // Same unit, or one that converts (metres → kilometres).
    const fits = (a: TileField, b: TileField) => !!a.unit && !!b.unit && unitFactor(a.unit, b.unit) !== null;
    const sameUnit = free.filter((t) => fits(f, t));
    if (sameUnit.length === 1 && source.filter((x) => fits(x, sameUnit[0])).length === 1)
      take(f, (t) => t === sameUnit[0]);
    else out[f.id] = 'new';
  }
  return out;
}

export interface MergePreviewSource {
  id: string;
  name: string;
  entries: number;
  /** Entries the target already has (same start and end): they are not copied. */
  duplicates: number;
}

export interface MergeResult {
  moved: number;
  duplicates: number;
  /** What `undoMerge` needs to put everything back. */
  undo: MergeUndo;
}

export interface MergeUndo {
  target: string;
  sources: string[];
  /** Entries as they were before the merge. */
  events: Record<string, unknown>[];
  addedFields: string[];
  /** What connectors remember before the merge (the meta keys they rewrite, e.g. import rules). */
  meta: Record<string, string | null>;
  /** The note that the server still has to move the links (`pending-links.ts`). */
  links: string | null;
}
