import { describe, expect, it } from 'vitest';
import { defaultMode, defaultViewMode, EVERYTHING, FAVORITES, UNGROUPED, showsUngrouped, inView, resolveView, groupNames, inGroup, searchTrackers, splitHome, defaultSort, sortTrackers } from './groups';

const trs = [{ grp: null }, { grp: 'Santé' }, { grp: 'Sport' }, { grp: 'Santé' }];

describe('groups', () => {
  it('lists group names once, in order of appearance', () => {
    expect(groupNames(trs)).toEqual(['Santé', 'Sport']);
    expect(groupNames([{ grp: null }])).toEqual([]);
  });
  it('filters by group, or keeps everything', () => {
    expect(inGroup(trs, 'Santé')).toHaveLength(2);
    expect(inGroup(trs, null)).toHaveLength(4);
    expect(inGroup(trs, 'Nope')).toEqual([]);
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
    const xs = [{ name: 'Fréquence cardiaque', grp: 'Santé' }, { name: 'Pas', grp: 'Santé' }, { name: 'Café', grp: null }];
    expect(searchTrackers(xs, 'FREQ')).toEqual([xs[0]]);
    expect(searchTrackers(xs, 'sante')).toEqual([xs[0], xs[1]]);
    expect(searchTrackers(xs, 'cafe')).toEqual([xs[2]]);
    expect(searchTrackers(xs, 'sante pas')).toEqual([xs[1]]);
    expect(searchTrackers(xs, 'zzz')).toEqual([]);
    expect(searchTrackers(xs, '  ')).toHaveLength(3);
    expect(searchTrackers(xs, 'github', (x) => (x.name === 'Café' ? 'GitHub · alex' : ''))).toEqual([xs[2]]);
  });

  it('resolves the home chip', () => {
    expect(resolveView(null, ['G'], true)).toEqual({ kind: 'favorites' });
    expect(resolveView(null, ['G'], false)).toEqual({ kind: 'all' });
    expect(resolveView(FAVORITES, [], false)).toEqual({ kind: 'all' });
    expect(resolveView(FAVORITES, [], true)).toEqual({ kind: 'favorites' });
    expect(resolveView(EVERYTHING, ['G'], true)).toEqual({ kind: 'all' });
    expect(resolveView('G', ['G'], true)).toEqual({ kind: 'group', name: 'G' });
    expect(resolveView('Gone', ['G'], true)).toEqual({ kind: 'all' });
  });

  it('shows No group only when it is non-empty and real groups exist', () => {
    expect(showsUngrouped([{ grp: null, pinned: 0 }, { grp: null, pinned: 0 }])).toBe(false);
    expect(showsUngrouped([{ grp: 'G', pinned: 0 }, { grp: 'H', pinned: 0 }])).toBe(false);
    expect(showsUngrouped([{ grp: 'G', pinned: 0 }, { grp: null, pinned: 1 }])).toBe(false);
    expect(showsUngrouped([{ grp: 'G', pinned: 0 }, { grp: null, pinned: 0 }])).toBe(true);
    expect(resolveView(UNGROUPED, ['G'], false, true)).toEqual({ kind: 'ungrouped' });
    expect(resolveView(UNGROUPED, ['G'], false, false)).toEqual({ kind: 'all' });
    const ts = [{ grp: 'G', pinned: 0 }, { grp: null, pinned: 0 }, { grp: null, pinned: 1 }];
    expect(inView(ts, { kind: 'ungrouped' })).toEqual([ts[1]]);
  });

  it('filters by chip and picks a default layout', () => {
    const ts = [
      { grp: 'G', pinned: 1, manual: 1 },
      { grp: null, pinned: 0, manual: 0 },
    ];
    expect(inView(ts, { kind: 'favorites' })).toEqual([ts[0]]);
    expect(inView(ts, { kind: 'all' })).toEqual(ts);
    expect(inView(ts, { kind: 'group', name: 'G' })).toEqual([ts[0]]);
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
    const v = (name: string, lastAt: number | null) => ({ tracker: { name }, stats: { lastAt } });
    const items = [v('zèbre', 5), v('Apple 10', null), v('apple 2', 9), v('Éclair', null)];
    expect(sortTrackers(items, 'manual').map((x) => x.tracker.name)).toEqual(['zèbre', 'Apple 10', 'apple 2', 'Éclair']);
    expect(sortTrackers(items, 'name').map((x) => x.tracker.name)).toEqual(['apple 2', 'Apple 10', 'Éclair', 'zèbre']);
    expect(sortTrackers(items, 'recent').map((x) => x.tracker.name)).toEqual(['apple 2', 'zèbre', 'Apple 10', 'Éclair']);
  });
});
