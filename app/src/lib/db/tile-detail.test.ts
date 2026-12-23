import { describe, expect, it } from 'vitest';
import { Store } from './store';
import { memorySql } from '../../test/sqlite';
import type { Tile } from '../types';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const base = {
  icon: null,
  color: null,
  polarity: 'good' as const,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};
const commit = (forge: string) => JSON.stringify({ forge, kind: 'github', login: 'a', sha: forge + Math.random() });

async function setup() {
  const s = new Store(await memorySql());
  const t = s.saveTile({ ...base, name: 'Run' }, [{ name: 'Distance', unit: 'km' }]);
  const [km] = s.listFields(t.id);
  const add = (at: string, extra: Record<string, unknown> = {}) =>
    s.saveEvent({ tile_id: t.id, occurred_at: at, ...extra } as never);
  return { s, t, km, add };
}

describe('the screen of one tile, read in the worker (ADR 0002)', () => {
  it('gives the views without entries, the day totals and the origins, with origins switched off', async () => {
    const { s, t, km, add } = await setup();
    add('2026-06-01T08:00:00Z', { measures: { [km.id]: 5 } });
    add('2026-06-01T18:00:00Z', { measures: { [km.id]: 7 } });
    const sourced = add('2026-06-02T08:00:00Z');
    s.upsert('event', {
      ...(s.getEvent(sourced.id) as unknown as Record<string, string | number | null>),
      source: commit('acc1'),
      updated_at: s.hlc.now(),
    });
    add('2026-07-01T08:00:00Z', { note: 'planned' });

    const d = s.tileDetail(t.id, NOW)!;
    expect(d.view.events).toEqual([]);
    expect(d.view.stats.count).toBe(3);
    expect(d.view.upcoming.map((e) => e.note)).toEqual(['planned']);
    expect(d.days.map((x) => [x.day, x.count])).toEqual([
      ['2026-06-01', 2],
      ['2026-06-02', 1],
    ]);
    expect(d.days[0].m[km.id].sum).toBe(12);
    expect(d.origins.map((o) => [o.group, o.n]).sort()).toEqual([
      ['', 3],
      ['forge:acc1', 1],
    ]);

    const hand = s.tileDetail(t.id, NOW, ['forge:acc1'])!;
    expect(hand.stats.stats.count).toBe(2);
    expect(hand.view.stats.count).toBe(3);
    expect(hand.days.map((x) => x.day)).toEqual(['2026-06-01']);
    expect(s.tileDetail('nope', NOW)).toBeNull();
    // The journal leaves the switched-off origins out before its limit.
    expect(s.pastEvents(t.id, NOW, 10)).toHaveLength(3);
    expect(s.pastEvents(t.id, NOW, 10, ['forge:acc1'])).toHaveLength(2);
    expect(s.pastEvents(t.id, NOW, 10, ['']).map((e) => e.occurred_at.slice(0, 10))).toEqual(['2026-06-02']);
  });

  it('reads the journal a page at a time, and the entries of one day', async () => {
    const { s, t, add } = await setup();
    for (let i = 1; i <= 5; i++) add(`2026-06-0${i}T08:00:00Z`);
    add('2026-06-20T08:00:00Z');
    const page = s.pastEvents(t.id, NOW, 3);
    expect(page.map((e) => e.occurred_at.slice(0, 10))).toEqual(['2026-06-05', '2026-06-04', '2026-06-03']);
    expect(s.dayEvents(t.id, '2026-06-02').map((e) => e.occurred_at.slice(0, 10))).toEqual(['2026-06-02']);
    expect(s.dayEvents(t.id, '2026-06-20')).toHaveLength(1);
    expect(s.dayEvents(t.id, '2026-06-20', [''])).toHaveLength(0);
    // A linked entry folded into another one is not a row: the page stays full.
    const [a, b] = s.pastEvents(t.id, NOW, 2);
    s.linkEvents(a.id, b.id);
    expect(s.pastEvents(t.id, NOW, 3).map((e) => e.occurred_at.slice(0, 10))).toEqual([
      '2026-06-05',
      '2026-06-03',
      '2026-06-02',
    ]);
  });

  it('leaves a period still running out of the journal', async () => {
    const s = new Store(await memorySql());
    const t = s.saveTile({ ...base, name: 'Sleep', span: 1 } as never, []);
    expect(s.getTile(t.id)!.span).toBe(1);
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-06-14T22:00:00Z', ended_at: '2026-06-15T06:00:00Z' } as never);
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-06-15T11:00:00Z' } as never);
    expect(s.pastEvents(t.id, NOW, 10).map((e) => e.ended_at)).toEqual(['2026-06-15T06:00:00.000Z']);
  });

  it('previews a draft over the saved entries, and counts what each source brought', async () => {
    const { s, t, add } = await setup();
    add('2026-06-01T08:00:00Z');
    const e = add('2026-06-02T08:00:00Z');
    s.upsert('event', {
      ...(s.getEvent(e.id) as unknown as Record<string, string | number | null>),
      source: commit('acc1'),
      updated_at: s.hlc.now(),
    });
    const draft: Tile = { ...s.getTile(t.id)!, name: 'Draft' };
    const v = s.previewView(draft, s.listFields(t.id), t.id, NOW);
    expect(v.events).toEqual([]);
    expect(v.stats.count).toBe(2);
    expect(v.tile.name).toBe('Draft');
    expect(s.previewView(draft, [], null, NOW).stats.count).toBe(0);
    expect(s.broughtIn(t.id)).toEqual({ forge: { n: 1, last: expect.any(String) } });
  });

  it('gives an entry among its neighbours, in the order of the journal', async () => {
    const { s, t, add } = await setup();
    // Two at the same moment: each is still visited once.
    const ids = ['01', '02', '02', '03', '04'].map((d) => add(`2026-06-${d}T08:00:00Z`).id);
    const planned = add('2026-07-01T08:00:00Z');
    const order = s.pastEvents(t.id, NOW, 10).map((e) => e.id);
    const mid = s.journalAround(t.id, order[2], NOW, [], 1)!;
    expect(mid.events.map((e) => e.id)).toEqual([order[3], order[2], order[1]]);
    expect(mid.at).toBe(1);
    const all = s.journalAround(t.id, ids[4], NOW)!;
    expect(all.events.map((e) => e.id)).toEqual([...order].reverse());
    expect(all.at).toBe(4);
    // Origins switched off are not neighbours; the entry itself still reads.
    expect(s.journalAround(t.id, ids[0], NOW, [''])).toMatchObject({ at: 0, events: [{ id: ids[0] }] });
    expect(s.journalAround(t.id, planned.id, NOW)).toBeNull();
    s.linkEvents(ids[0], ids[1]);
    expect(s.journalAround(t.id, ids[1], NOW)).toBeNull();
  });
});
