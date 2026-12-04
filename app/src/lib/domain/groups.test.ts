import { describe, expect, it } from 'vitest';
import { groupNames, inGroup } from './groups';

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
});
