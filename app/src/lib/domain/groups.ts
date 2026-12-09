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

export type SortMode = 'manual' | 'name' | 'recent';
export const SORT_MODES: readonly SortMode[] = ['manual', 'name', 'recent'];

/** Lists read best alphabetically; tiles keep the order the user dragged them into. */
export function defaultSort(mode: HomeMode): SortMode {
  return mode === 'list' ? 'name' : 'manual';
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Sorts what a chip shows. `manual` keeps the given order; `recent` puts the latest activity first, never-used trackers last (by name). */
export function sortTrackers<T extends { tracker: Pick<Tracker, 'name'>; stats: { lastAt: number | null } }>(items: readonly T[], sort: SortMode): T[] {
  if (sort === 'manual') return [...items];
  const byName = (a: T, b: T) => collator.compare(a.tracker.name, b.tracker.name);
  if (sort === 'name') return [...items].sort(byName);
  return [...items].sort((a, b) => (b.stats.lastAt ?? -Infinity) - (a.stats.lastAt ?? -Infinity) || byName(a, b));
}

/** Home chips that are not groups. Stored as-is on the device, so they cannot clash with a group name. */
export const FAVORITES = '\u0001favorites';
export const EVERYTHING = '\u0001all';
export const UNGROUPED = '\u0001ungrouped';
export type HomeView = { kind: 'favorites' } | { kind: 'ungrouped' } | { kind: 'all' } | { kind: 'group'; name: string };

/**
 * The home chip to show: the remembered one if it still exists, otherwise Favorites
 * when something is pinned, otherwise All. Favorites vanish when nothing is pinned any more.
 */
export function resolveView(stored: string | null, groups: readonly string[], hasPinned: boolean, showUngrouped = false): HomeView {
  if (stored === FAVORITES && hasPinned) return { kind: 'favorites' };
  if (stored === UNGROUPED && showUngrouped) return { kind: 'ungrouped' };
  if (stored === EVERYTHING) return { kind: 'all' };
  if (stored !== null && groups.includes(stored)) return { kind: 'group', name: stored };
  return hasPinned && stored === null ? { kind: 'favorites' } : { kind: 'all' };
}

/** The « No group » chip (trackers found only under All) only appears when it has something to show and there are real groups to tell it apart from. */
export function showsUngrouped(trackers: readonly Pick<Tracker, 'grp' | 'pinned'>[]): boolean {
  return groupNames(trackers).length > 0 && trackers.some(isUngrouped);
}

/** Only in All: no group, and not a favorite (a favorite counts as being in a group, since it is found under Favorites). */
export function isUngrouped(tr: Pick<Tracker, 'grp' | 'pinned'>): boolean {
  return !tr.grp && tr.pinned !== 1;
}

/** The trackers a chip shows. */
export function inView<T extends Pick<Tracker, 'grp' | 'pinned'>>(trackers: readonly T[], view: HomeView): T[] {
  if (view.kind === 'favorites') return trackers.filter((tr) => tr.pinned === 1);
  if (view.kind === 'ungrouped') return trackers.filter(isUngrouped);
  return view.kind === 'all' ? [...trackers] : inGroup(trackers, view.name);
}

/** Default layout of a chip: All becomes a list once favorites hold the tiles you use; the rest follows `defaultMode`. */
export function defaultViewMode(view: HomeView, trackers: readonly Pick<Tracker, 'manual' | 'pinned'>[]): HomeMode {
  if (view.kind === 'favorites') return 'tiles';
  if (view.kind === 'all') return trackers.some((tr) => tr.pinned === 1) ? 'list' : defaultMode(trackers);
  return defaultMode(trackers);
}

/** Tiles or compact rows, following the chip's mode. */
export function splitHome<T>(items: readonly T[], mode: HomeMode): { tiles: T[]; rows: T[] } {
  return mode === 'list' ? { tiles: [], rows: [...items] } : { tiles: [...items], rows: [] };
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
