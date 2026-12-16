import type { TagRow, Tile } from '../types';
import { tagsOf } from './tags';

/** The place of each tag, from the tag rows (the ones deleted have none). */
const placeOf = (rows: readonly TagRow[]) => new Map(rows.filter((r) => !r.deleted).map((r) => [r.id, r.position]));

/**
 * The tag names in use (some tile carries them): the ones the user placed first, in their order, then
 * the others in the order they first appear among the tiles.
 */
export function tagNames(tiles: readonly Pick<Tile, 'grp' | 'tags'>[], rows: readonly TagRow[] = []): string[] {
  const seen: string[] = [];
  for (const tr of tiles) for (const tag of tagsOf(tr)) if (!seen.includes(tag)) seen.push(tag);
  const place = placeOf(rows);
  // A stable sort: tags with no place keep their first-seen order.
  return seen.sort((a, b) => (place.get(a.toLowerCase()) ?? Infinity) - (place.get(b.toLowerCase()) ?? Infinity));
}

/** Every tag that exists: those in use, and the ones created in Settings that no tile carries yet. */
export function definedTags(tiles: readonly Pick<Tile, 'grp' | 'tags'>[], rows: readonly TagRow[] = []): string[] {
  const used = tagNames(tiles, rows);
  const known = new Set(used.map((x) => x.toLowerCase()));
  const empty = rows
    .filter((r) => !r.deleted && !known.has(r.id))
    .map((r) => ({ name: r.name ?? r.id, at: r.position }));
  const place = placeOf(rows);
  return [...used.map((name) => ({ name, at: place.get(name.toLowerCase()) ?? Infinity })), ...empty]
    .sort((a, b) => a.at - b.at)
    .map((x) => x.name);
}

/** Home filter: null = every tile, otherwise only the tiles carrying that tag. */
export function inTag<T extends Pick<Tile, 'grp' | 'tags'>>(tiles: readonly T[], tag: string | null): T[] {
  return tag === null ? [...tiles] : tiles.filter((tr) => tagsOf(tr).includes(tag));
}

export type HomeMode = 'tiles' | 'list';

/** A tag fed only by external data (nothing to press) reads better as a list; the rest stays tiles. */
export function defaultMode(tiles: readonly Pick<Tile, 'manual'>[]): HomeMode {
  return tiles.length > 0 && tiles.every((tr) => tr.manual === 0) ? 'list' : 'tiles';
}

export type SortMode = 'manual' | 'name' | 'recent';
export const SORT_MODES: readonly SortMode[] = ['manual', 'name', 'recent'];

/** Lists read best alphabetically; tiles keep the order the user dragged them into. */
export function defaultSort(mode: HomeMode): SortMode {
  return mode === 'list' ? 'name' : 'manual';
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Sorts what a chip shows. `manual` keeps the given order; `recent` puts the latest activity first, never-used tiles last (by name). */
export function sortTiles<T extends { tile: Pick<Tile, 'name'>; stats: { lastAt: number | null } }>(
  items: readonly T[],
  sort: SortMode,
): T[] {
  if (sort === 'manual') return [...items];
  const byName = (a: T, b: T) => collator.compare(a.tile.name, b.tile.name);
  if (sort === 'name') return [...items].sort(byName);
  return [...items].sort((a, b) => (b.stats.lastAt ?? -Infinity) - (a.stats.lastAt ?? -Infinity) || byName(a, b));
}

/** Home chips that are not tags. Stored as-is on the device, so they cannot clash with a tag name. */
export const FAVORITES = '\u0001favorites';
export const EVERYTHING = '\u0001all';
export const UNTAGGED = '\u0001ungrouped'; // value kept: it is already stored on devices
export type HomeView = { kind: 'favorites' } | { kind: 'untagged' } | { kind: 'all' } | { kind: 'tag'; name: string };

/**
 * The home chip to show: the remembered one if it still exists, otherwise Favorites
 * when something is pinned, otherwise All. Favorites vanish when nothing is pinned any more.
 */
export function resolveView(
  stored: string | null,
  tags: readonly string[],
  hasPinned: boolean,
  showUntagged = false,
): HomeView {
  if (stored === FAVORITES && hasPinned) return { kind: 'favorites' };
  if (stored === UNTAGGED && showUntagged) return { kind: 'untagged' };
  if (stored === EVERYTHING) return { kind: 'all' };
  if (stored !== null && tags.includes(stored)) return { kind: 'tag', name: stored };
  return hasPinned && stored === null ? { kind: 'favorites' } : { kind: 'all' };
}

/** The « No tag » chip (tiles found only under All) only appears when it has something to show and there are real tags to tell it apart from. */
export function showsUntagged(tiles: readonly Pick<Tile, 'grp' | 'tags' | 'pinned'>[]): boolean {
  return tagNames(tiles).length > 0 && tiles.some(isUntagged);
}

/** Only in All: no tag, and not a favorite (a favorite counts as filed, since it is found under Favorites). */
export function isUntagged(tr: Pick<Tile, 'grp' | 'tags' | 'pinned'>): boolean {
  return tagsOf(tr).length === 0 && tr.pinned !== 1;
}

/** The tiles a chip shows. */
export function inView<T extends Pick<Tile, 'grp' | 'tags' | 'pinned'>>(tiles: readonly T[], view: HomeView): T[] {
  if (view.kind === 'favorites') return tiles.filter((tr) => tr.pinned === 1);
  if (view.kind === 'untagged') return tiles.filter(isUntagged);
  return view.kind === 'all' ? [...tiles] : inTag(tiles, view.name);
}

/** Default layout of a chip: All becomes a list once favorites hold the tiles you use; the rest follows `defaultMode`. */
export function defaultViewMode(view: HomeView, tiles: readonly Pick<Tile, 'manual' | 'pinned'>[]): HomeMode {
  if (view.kind === 'favorites') return 'tiles';
  if (view.kind === 'all') return tiles.some((tr) => tr.pinned === 1) ? 'list' : defaultMode(tiles);
  return defaultMode(tiles);
}

/** Tiles or compact rows, following the chip's mode. */
export function splitHome<T>(items: readonly T[], mode: HomeMode): { tiles: T[]; rows: T[] } {
  return mode === 'list' ? { tiles: [], rows: [...items] } : { tiles: [...items], rows: [] };
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Tiles whose name, tags (or `extra` text, such as the origin of their entries) contains every word of the query, ignoring case and accents. */
export function searchTiles<T extends Pick<Tile, 'name' | 'grp' | 'tags'>>(
  items: readonly T[],
  query: string,
  extra: (x: T) => string = () => '',
): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((x) => {
    const hay = fold(`${x.name} ${tagsOf(x).join(' ')} ${extra(x)}`);
    return words.every((w) => hay.includes(w));
  });
}
