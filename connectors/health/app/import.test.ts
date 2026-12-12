import { describe, expect, it } from 'vitest';
import { Store } from '@app/lib/db/store';
import { SqliteSql } from '@app/lib/db/sql';
import { memorySql, sqlite3 } from '@app/test/sqlite';
import { tagsOf } from '@app/lib/domain/tags';
import { importHealth, mergeMeta, onMerge } from './import';
import type { HealthItem } from './plan';

async function newStore() {
  return new Store(await memorySql());
}

describe('Apple Health import', () => {
  const item = (id: string, extra: Partial<HealthItem> = {}): HealthItem => ({
    id,
    key: 'bp',
    uid: id,
    start: '2026-12-02T07:00:00.000Z',
    end: null,
    tz_offset: 60,
    measures: null,
    note: null,
    hash: 'h1',
    ...extra,
  });
  const setup = async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Tension',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [{ name: 'Sys', unit: 'mmHg' }],
    );
    return { s, t, f: s.listFields(t.id)[0].id };
  };

  it('gives each tile one tag per source feeding it, next to its own tags', async () => {
    const { s, t } = await setup();
    const mine = s.saveTile(
      {
        name: 'Pas',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
        grp: 'Sport',
      },
      [],
    );
    const hand = s.saveTile(
      {
        name: 'Eau',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [],
    );
    importHealth(s, t.id, [item('g1')]);
    importHealth(s, mine.id, [item('g2')]);
    const e = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T10:00:00Z' });
    (s as unknown as { sql: { run(q: string, p: unknown[]): void } }).sql.run(
      'UPDATE event SET source = ? WHERE id = ?',
      [JSON.stringify({ trace: 'gpx', uid: 'strava:1', from: 'strava', h: '' }), e.id],
    );
    const tags = { health: 'Apple Health', strava: 'Strava', lichess: 'Lichess' };
    expect(s.tagSources(tags)).toBe(2);
    expect(tagsOf(s.getTile(t.id)!)).toEqual(['Apple Health', 'Strava']);
    expect(tagsOf(s.getTile(mine.id)!)).toEqual(['Sport', 'Apple Health']);
    expect(tagsOf(s.getTile(hand.id)!)).toEqual([]);
    expect(s.tagSources(tags)).toBe(0);
  });

  it('adds the entries with their origin, and adds nothing the second time', async () => {
    const { s, t, f } = await setup();
    const items = [item('e1', { measures: { x: 1 } }), item('e2')];
    items[0].measures = { [f]: 122 };
    expect(importHealth(s, t.id, items)).toEqual({ added: 2, updated: 0, unchanged: 0, skipped: 0 });
    const [a] = s.listEvents(t.id).filter((e) => e.id === 'e1');
    expect(a.measures).toEqual({ [f]: 122 });
    expect(JSON.parse(a.source!)).toEqual({ health: 'bp', uid: 'e1', h: 'h1' });
    expect(importHealth(s, t.id, [...items, items[0]])).toEqual({ added: 0, updated: 0, unchanged: 2, skipped: 0 });
    expect(s.listEvents(t.id)).toHaveLength(2);
  });

  it('corrects an entry the file reads differently, and keeps its note', async () => {
    const { s, t, f } = await setup();
    importHealth(s, t.id, [item('e1', { measures: { [f]: 122 } })]);
    const [e] = s.listEvents(t.id);
    s.saveEvent({ id: e.id, tile_id: t.id, note: 'after coffee', occurred_at: e.occurred_at });
    expect(importHealth(s, t.id, [item('e1', { measures: { [f]: 125 }, hash: 'h2' })])).toMatchObject({ updated: 1 });
    const [after] = s.listEvents(t.id);
    expect(after.measures).toEqual({ [f]: 125 });
    expect(after.note).toBe('after coffee');
  });

  it('imports a big batch in linear time', async () => {
    const { s, t } = await setup();
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        item(`b${i}`, { start: new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString() }),
      );
    const t0 = performance.now();
    importHealth(s, t.id, many(1000));
    const small = performance.now() - t0;
    const t1 = performance.now();
    importHealth(s, t.id, many(5000).slice(1000));
    const big = performance.now() - t1;
    expect(s.listEvents(t.id)).toHaveLength(5000);
    // 4x more rows into a table that grows to 5x: linear is ~4x, a scan per row is ~20x
    expect(big).toBeLessThan(small * 10);
  }, 60_000);

  it('counts without writing on a dry run', async () => {
    const { s, t } = await setup();
    expect(importHealth(s, t.id, [item('e1')], true).added).toBe(1);
    expect(s.listEvents(t.id)).toHaveLength(0);
    importHealth(s, t.id, [item('e1')]);
    expect(importHealth(s, t.id, [item('e1', { hash: 'h2' })], true).updated).toBe(1);
    expect(s.listEvents(t.id)[0].source).toContain('"h":"h1"');
  });

  it('does not bring back what is in the trash or erased for good', async () => {
    const { s, t } = await setup();
    importHealth(s, t.id, [item('e1'), item('e2')]);
    s.deleteEvent('e1');
    expect(importHealth(s, t.id, [item('e1', { hash: 'h2' })])).toEqual({
      added: 0,
      updated: 0,
      unchanged: 0,
      skipped: 1,
    });
    s.deleteEvent('e2');
    s.purgeEvent('e2');
    expect(importHealth(s, t.id, [item('e2')])).toMatchObject({ added: 0, skipped: 1 });
    expect(s.listEvents(t.id)).toHaveLength(0);
  });

  it('refuses an unknown tile', async () => {
    const { s } = await setup();
    expect(() => importHealth(s, 'nope', [])).toThrow();
  });
});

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
