import { describe, expect, it } from 'vitest';
import {
  defaultMode,
  defaultViewMode,
  EVERYTHING,
  FAVORITES,
  UNTAGGED,
  showsUntagged,
  inView,
  resolveView,
  definedTags,
  tagNames,
  inTag,
  searchTiles,
  splitHome,
  defaultSort,
  sortTiles,
} from './groups';

const row = (id: string, position: number, deleted = 0) => ({ id, name: null, position, deleted });
const trs = [{ grp: null }, { grp: 'Santé' }, { grp: 'Sport' }, { grp: 'Santé' }];

describe('groups', () => {
  it('lists group names once, in order of appearance', () => {
    expect(tagNames(trs)).toEqual(['Santé', 'Sport']);
    expect(tagNames([{ grp: null }])).toEqual([]);
  });
  it('puts the tags the user placed first, in their order, then the others as they appear', () => {
    expect(tagNames(trs, [row('sport', 0)])).toEqual(['Sport', 'Santé']);
    expect(tagNames(trs, [row('santé', 1), row('sport', 0)])).toEqual(['Sport', 'Santé']);
    expect(tagNames(trs, [row('gone', 0)])).toEqual(['Santé', 'Sport']);
  });
  it('lists defined tags, including empty ones, but not deleted ones', () => {
    const rows = [row('vide', 0), row('sport', 1), row('santé', 2, 1)];
    expect(definedTags(trs, rows)).toEqual(['vide', 'Sport', 'Santé']);
    expect(tagNames(trs, rows)).toEqual(['Sport', 'Santé']);
  });
  it('filters by group, or keeps everything', () => {
    expect(inTag(trs, 'Santé')).toHaveLength(2);
    expect(inTag(trs, null)).toHaveLength(4);
    expect(inTag(trs, 'Nope')).toEqual([]);
  });
  it('uses a list by default only for groups with nothing to press', () => {
    expect(defaultMode([{ manual: 0 }, { manual: 0 }])).toBe('list');
    expect(defaultMode([{ manual: 0 }, { manual: null }])).toBe('tiles');
    expect(defaultMode([])).toBe('tiles');
  });
  it('splits tiles and rows', () => {
    const xs = [{ pinned: 1 }, { pinned: null }, { pinned: 1 }];
    expect(splitHome(xs, 'list')).toEqual({ tiles: [], rows: xs });
    expect(splitHome(xs, 'tiles')).toEqual({ tiles: xs, rows: [] });
  });
  it('searches names and groups, ignoring case and accents, all words required', () => {
    const xs = [
      { name: 'Fréquence cardiaque', grp: 'Santé' },
      { name: 'Pas', grp: 'Santé' },
      { name: 'Café', grp: null },
    ];
    expect(searchTiles(xs, 'FREQ')).toEqual([xs[0]]);
    expect(searchTiles(xs, 'sante')).toEqual([xs[0], xs[1]]);
    expect(searchTiles(xs, 'cafe')).toEqual([xs[2]]);
    expect(searchTiles(xs, 'sante pas')).toEqual([xs[1]]);
    expect(searchTiles(xs, 'zzz')).toEqual([]);
    expect(searchTiles(xs, '  ')).toHaveLength(3);
    expect(searchTiles(xs, 'github', (x) => (x.name === 'Café' ? 'GitHub · alex' : ''))).toEqual([xs[2]]);
  });

  it('resolves the home chip', () => {
    expect(resolveView(null, ['G'], true)).toEqual({ kind: 'favorites' });
    expect(resolveView(null, ['G'], false)).toEqual({ kind: 'all' });
    expect(resolveView(FAVORITES, [], false)).toEqual({ kind: 'all' });
    expect(resolveView(FAVORITES, [], true)).toEqual({ kind: 'favorites' });
    expect(resolveView(EVERYTHING, ['G'], true)).toEqual({ kind: 'all' });
    expect(resolveView('G', ['G'], true)).toEqual({ kind: 'tag', name: 'G' });
    expect(resolveView('Gone', ['G'], true)).toEqual({ kind: 'all' });
  });

  it('shows No group only when it is non-empty and real groups exist', () => {
    expect(
      showsUntagged([
        { grp: null, pinned: 0 },
        { grp: null, pinned: 0 },
      ]),
    ).toBe(false);
    expect(
      showsUntagged([
        { grp: 'G', pinned: 0 },
        { grp: 'H', pinned: 0 },
      ]),
    ).toBe(false);
    expect(
      showsUntagged([
        { grp: 'G', pinned: 0 },
        { grp: null, pinned: 1 },
      ]),
    ).toBe(false);
    expect(
      showsUntagged([
        { grp: 'G', pinned: 0 },
        { grp: null, pinned: 0 },
      ]),
    ).toBe(true);
    expect(resolveView(UNTAGGED, ['G'], false, true)).toEqual({ kind: 'untagged' });
    expect(resolveView(UNTAGGED, ['G'], false, false)).toEqual({ kind: 'all' });
    const ts = [
      { grp: 'G', pinned: 0 },
      { grp: null, pinned: 0 },
      { grp: null, pinned: 1 },
    ];
    expect(inView(ts, { kind: 'untagged' })).toEqual([ts[1]]);
  });

  it('filters by chip and picks a default layout', () => {
    const ts = [
      { grp: 'G', pinned: 1, manual: 1 },
      { grp: null, pinned: 0, manual: 0 },
    ];
    expect(inView(ts, { kind: 'favorites' })).toEqual([ts[0]]);
    expect(inView(ts, { kind: 'all' })).toEqual(ts);
    expect(inView(ts, { kind: 'tag', name: 'G' })).toEqual([ts[0]]);
    expect(defaultViewMode({ kind: 'favorites' }, ts)).toBe('tiles');
    expect(defaultViewMode({ kind: 'all' }, ts)).toBe('list');
    expect(defaultViewMode({ kind: 'all' }, [ts[1]])).toBe('list');
    expect(defaultViewMode({ kind: 'all' }, [{ pinned: 0, manual: 1 }])).toBe('tiles');
  });

  it('sorts lists A to Z by default, keeps tiles in their manual order', () => {
    expect(defaultSort('list')).toBe('name');
    expect(defaultSort('tiles')).toBe('manual');
  });

  it('sorts by name (accents, case, numbers) or latest activity, never-used last', () => {
    const v = (name: string, lastAt: number | null) => ({ tile: { name }, stats: { lastAt } });
    const items = [v('zèbre', 5), v('Apple 10', null), v('apple 2', 9), v('Éclair', null)];
    expect(sortTiles(items, 'manual').map((x) => x.tile.name)).toEqual(['zèbre', 'Apple 10', 'apple 2', 'Éclair']);
    expect(sortTiles(items, 'name').map((x) => x.tile.name)).toEqual(['apple 2', 'Apple 10', 'Éclair', 'zèbre']);
    expect(sortTiles(items, 'recent').map((x) => x.tile.name)).toEqual(['apple 2', 'zèbre', 'Apple 10', 'Éclair']);
  });
});

describe('tags', () => {
  const tr = [
    { grp: 'A', tags: '["A","B"]' },
    { grp: 'B', tags: '["B"]' },
    { grp: null, tags: null },
  ];
  it("lists every tag once and filters by any of a tile's tags", () => {
    expect(tagNames(tr)).toEqual(['A', 'B']);
    expect(inTag(tr, 'B')).toEqual([tr[0], tr[1]]);
    expect(inTag(tr, 'A')).toEqual([tr[0]]);
  });
  it('searches in every tag', () => {
    expect(
      searchTiles(
        tr.map((x, i) => ({ ...x, name: `n${i}` })),
        'b',
      ).map((x) => x.name),
    ).toEqual(['n0', 'n1']);
  });
});
