/** The chips that filter the tiles, in the home screen's order; the overview shows the same ones. */
import { EVERYTHING, FAVORITES, UNTAGGED, inView, showsUntagged, tagNames, type HomeView } from './domain/groups';
import { tagIcon } from './domain/source-tags';
import { t } from './i18n/index.svelte';
import { lookOf } from './sources.svelte';
import type { TagRow, Tile } from './types';

export interface HomeChip {
  /** What is remembered for this chip: a tag name, or one of the reserved keys. */
  key: string;
  view: HomeView;
  label: string;
  icon: string;
  count: number;
}

export function homeChips(tiles: readonly Tile[], tagRows: readonly TagRow[]): HomeChip[] {
  const list: HomeChip[] = [];
  const add = (key: string, view: HomeView, label: string, icon: string) =>
    list.push({ key, view, label, icon, count: inView(tiles, view).length });
  if (tiles.some((tr) => tr.pinned === 1)) add(FAVORITES, { kind: 'favorites' }, t('dash.favorites'), '⭐');
  for (const g of tagNames(tiles, tagRows)) add(g, { kind: 'tag', name: g }, g, tagIcon(g, t, lookOf));
  if (showsUntagged(tiles)) add(UNTAGGED, { kind: 'untagged' }, t('dash.untagged'), '');
  add(EVERYTHING, { kind: 'all' }, t('dash.all'), '');
  return list;
}
