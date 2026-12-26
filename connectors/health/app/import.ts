import type { Store } from '@app/lib/db/store';
import { META_KEY } from './plan';

/** The meta the store restores when a merge is undone. */
export const mergeMeta = [META_KEY];

/** Apple Health rules that pointed at a merged tile now point at the target. */
export function onMerge(store: Store, targetId: string, mapping: Map<string, Record<string, string | null>>): void {
  const raw = store.getMeta(META_KEY);
  if (!raw) return;
  let rules: Record<string, { tile: string | null; fields?: Record<string, string | null> }>;
  try {
    rules = JSON.parse(raw);
  } catch {
    return;
  }
  let changed = false;
  for (const r of Object.values(rules)) {
    const dest = r.tile ? mapping.get(r.tile) : undefined;
    if (!dest || !r.tile) continue;
    r.tile = targetId;
    r.fields = Object.fromEntries(
      Object.entries(r.fields ?? {}).map(([slot, fid]) => [slot, fid ? (dest[fid] ?? null) : null]),
    );
    changed = true;
  }
  if (changed) store.setMeta(META_KEY, JSON.stringify(rules));
}
