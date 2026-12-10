import type { Tracker } from '../types';

export const MAX_TAG_LENGTH = 40;
export const MAX_TAGS = 20;

/** Trims, caps the length, drops blanks and case-insensitive duplicates (first spelling wins). */
export function normalizeTags(raw: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const r of raw) {
    if (typeof r !== 'string') continue;
    const name = r.trim().slice(0, MAX_TAG_LENGTH);
    if (name && !out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/**
 * The tags of a tracker. `tags` is a JSON array; the legacy `grp` column mirrors its first tag.
 * A row that was never tagged (`tags` null), or whose `grp` was changed alone by an older client,
 * reads as the single tag `grp`.
 */
export function tagsOf(tr: Pick<Tracker, 'grp' | 'tags'>): string[] {
  let parsed: string[] | null = null;
  if (tr.tags) {
    try {
      const v: unknown = JSON.parse(tr.tags);
      if (Array.isArray(v)) parsed = normalizeTags(v);
    } catch {
      parsed = null;
    }
  }
  const grp = tr.grp?.trim() || null;
  if (parsed === null || (parsed[0] ?? null) !== grp) return grp ? [grp] : [];
  return parsed;
}

/** The column values for a list of tags. */
export function tagColumns(tags: readonly string[]): { tags: string | null; grp: string | null } {
  const list = normalizeTags(tags);
  return { tags: list.length ? JSON.stringify(list) : null, grp: list[0] ?? null };
}
