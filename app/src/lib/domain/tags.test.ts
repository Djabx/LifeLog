import { describe, expect, it } from 'vitest';
import { normalizeTags, tagColumns, tagsOf, MAX_TAGS } from './tags';

describe('tags', () => {
  it('normalizes: trims, drops blanks and case-insensitive duplicates, caps length and count', () => {
    expect(normalizeTags([' Sport ', 'sport', '', 3, 'Santé'])).toEqual(['Sport', 'Santé']);
    expect(normalizeTags(['x'.repeat(60)])[0]).toHaveLength(40);
    expect(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(MAX_TAGS);
  });
  it('reads tags, falling back to the legacy group', () => {
    expect(tagsOf({ grp: null, tags: null })).toEqual([]);
    expect(tagsOf({ grp: 'G', tags: null })).toEqual(['G']);
    expect(tagsOf({ grp: 'A', tags: '["A","B"]' })).toEqual(['A', 'B']);
    // an older client changed the group alone
    expect(tagsOf({ grp: 'Z', tags: '["A","B"]' })).toEqual(['Z']);
    expect(tagsOf({ grp: null, tags: '["A"]' })).toEqual([]);
    expect(tagsOf({ grp: 'A', tags: 'nope' })).toEqual(['A']);
    expect(tagsOf({ grp: 'A', tags: '{"a":1}' })).toEqual(['A']);
  });
  it('writes the columns, mirroring the first tag into the legacy group', () => {
    expect(tagColumns([])).toEqual({ tags: null, grp: null });
    expect(tagColumns(['A', ' B '])).toEqual({ tags: '["A","B"]', grp: 'A' });
  });
});
