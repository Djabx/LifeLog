import { describe, expect, it } from 'vitest';
import { defaultMode, groupNames, inGroup, searchTrackers, splitHome } from './groups';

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
    expect(splitHome(xs, (x) => x.pinned === 1, null, 'tiles')).toEqual({ tiles: [xs[0], xs[2]], rows: [xs[1]] });
    expect(splitHome([xs[1]], (x) => x.pinned === 1, null, 'tiles')).toEqual({ tiles: [xs[1]], rows: [] });
    expect(splitHome(xs, (x) => x.pinned === 1, 'G', 'list')).toEqual({ tiles: [], rows: xs });
    expect(splitHome(xs, (x) => x.pinned === 1, 'G', 'tiles')).toEqual({ tiles: xs, rows: [] });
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
});
