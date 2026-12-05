import type { Tracker } from '../types';

/** The group names in use, in the order they first appear among the trackers. */
export function groupNames(trackers: readonly Pick<Tracker, 'grp'>[]): string[] {
  const seen: string[] = [];
  for (const tr of trackers) if (tr.grp && !seen.includes(tr.grp)) seen.push(tr.grp);
  return seen;
}

/** Home filter: null = every tracker, otherwise only the trackers of that group. */
export function inGroup<T extends Pick<Tracker, 'grp'>>(trackers: readonly T[], group: string | null): T[] {
  return group === null ? [...trackers] : trackers.filter((tr) => tr.grp === group);
}

export type HomeMode = 'tiles' | 'list';

/** A group fed only by external data (nothing to press) reads better as a list; the rest stays tiles. */
export function defaultMode(trackers: readonly Pick<Tracker, 'manual'>[]): HomeMode {
  return trackers.length > 0 && trackers.every((tr) => tr.manual === 0) ? 'list' : 'tiles';
}

/**
 * Which trackers are shown as tiles and which as compact rows.
 * A group chip follows its mode. On "All", pinned trackers are tiles and the rest is a list,
 * as soon as something is pinned; with no pin, everything stays a tile.
 */
export function splitHome<T>(items: readonly T[], pinnedOf: (x: T) => boolean, group: string | null, mode: HomeMode): { tiles: T[]; rows: T[] } {
  if (group !== null) return mode === 'list' ? { tiles: [], rows: [...items] } : { tiles: [...items], rows: [] };
  const pinned = items.filter(pinnedOf);
  return pinned.length ? { tiles: pinned, rows: items.filter((x) => !pinnedOf(x)) } : { tiles: [...items], rows: [] };
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Trackers whose name, group (or `extra` text, such as the origin of their entries) contains every word of the query, ignoring case and accents. */
export function searchTrackers<T extends Pick<Tracker, 'name' | 'grp'>>(items: readonly T[], query: string, extra: (x: T) => string = () => ''): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((x) => {
    const hay = fold(`${x.name} ${x.grp ?? ''} ${extra(x)}`);
    return words.every((w) => hay.includes(w));
  });
}
