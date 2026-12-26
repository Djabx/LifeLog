import { describe, expect, it } from 'vitest';
import { Store } from '@app/lib/db/store';
import { memorySql } from '@app/test/sqlite';
import { mergeMeta, onMerge } from './import';

async function newStore() {
  return new Store(await memorySql());
}

describe('Apple Health rules when tiles are merged', () => {
  it('leaves alone what it cannot read, and rules that point elsewhere', async () => {
    const s = await newStore();
    expect(() => onMerge(s, 't', new Map())).not.toThrow();
    s.setMeta('health.rules', 'not json');
    onMerge(s, 't', new Map());
    expect(s.getMeta('health.rules')).toBe('not json');
    const rules = JSON.stringify({ a: { tile: 'x', fields: {} }, b: { tile: null } });
    s.setMeta('health.rules', rules);
    onMerge(s, 't', new Map([['other', {}]]));
    expect(s.getMeta('health.rules')).toBe(rules);
    expect(mergeMeta).toEqual(['health.rules']);
  });
});
