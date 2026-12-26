import { describe, expect, it } from 'vitest';
import { figureOf, spanFigure } from './figure';
import { buildView } from './domain/view';
import type { LifeEvent, Tile } from './types';

const NOW = Date.parse('2026-12-07T10:00:00Z');
const tile = {
  id: 't',
  name: 'Jours sans elle',
  polarity: 'neutral',
  display_mode: 'frequency',
  span: 1,
  sort_order: 0,
  created_at: '2026-01-01T00:00:00Z',
} as unknown as Tile;
const period = (from: string, to: string | null): LifeEvent =>
  ({
    id: from,
    tile_id: 't',
    occurred_at: from,
    ended_at: to,
    tz_offset: 0,
    measures: null,
    note: null,
  }) as LifeEvent;
const view = (events: LifeEvent[]) => buildView(tile, [], events, NOW, 0);

describe('spanFigure', () => {
  it('says a period with a planned end is running, and when it should end', () => {
    const f = spanFigure(view([period('2026-12-06T14:30:00Z', '2026-12-16T22:00:00Z')]), NOW);
    expect(f.big).toBe('Ends in 9 days');
    expect(f.live).toMatch(/^Running · ends .*16 Dec$/);
    expect(f.sub).toMatch(/^Started .*6 Dec, \d.* · for .*$/);
    expect(f.bar).toBeGreaterThan(0.07);
    expect(f.bar).toBeLessThan(0.09);
    expect(f.sub).not.toContain('last time');
  });

  it('says only the time when the period started today', () => {
    const f = spanFigure(view([period('2026-12-07T08:00:00Z', null)]), NOW);
    expect(f.big).not.toContain('Ends');
    expect(f.live).toMatch(/^Running since \d/);
    expect(f.bar).toBeUndefined();
  });

  it('shows the last finished period, the average length and the next planned period apart', () => {
    const f = spanFigure(
      view([
        period('2026-09-28T13:15:00Z', '2026-10-17T18:45:00Z'),
        period('2026-10-24T15:15:00Z', '2026-12-04T22:30:00Z'),
        period('2026-12-16T09:00:00Z', '2026-12-20T09:00:00Z'),
      ]),
      NOW,
    );
    expect(f.live).toBeUndefined();
    expect(f.sub).toMatch(/^ended .* · next period in 9 days$/);
    expect(f.sub).toContain('next period in 9 days');
    expect(f.sub).not.toContain('average');
  });

  it('only announces the next period when nothing has happened yet', () => {
    const f = spanFigure(view([period('2026-12-16T09:00:00Z', null)]), NOW);
    expect(f.none).toBe(true);
    expect(f.sub).toBe('next period in 9 days');
  });
});

describe('success rate tile', () => {
  it('shows the average of a measure over the month, with the measure name', () => {
    const f = { id: 'w', tile_id: 't', name: 'Win', unit: '%', sort_order: 0 } as never;
    const ev = (at: string, v: number) =>
      ({ id: at, tile_id: 't', occurred_at: at, tz_offset: 0, measures: { w: v }, note: null }) as LifeEvent;
    const tr = { ...tile, span: null, display: 'measure:w:avg:month' } as Tile;
    const v = buildView(
      tr,
      [f],
      [
        ev('2026-12-01T10:00:00Z', 100),
        ev('2026-12-02T10:00:00Z', 50),
        ev('2026-12-03T10:00:00Z', 0),
        ev('2026-11-20T10:00:00Z', 0),
      ],
      NOW,
      0,
    );
    const fig = figureOf(v, v.display, NOW);
    expect(fig.big).toMatch(/^50 %$/);
    expect(fig.sub).toBe("Win · this month's average");
    const none = figureOf(buildView(tr, [f], [ev('2026-11-20T10:00:00Z', 0)], NOW, 0), v.display, NOW);
    expect(none).toMatchObject({ big: '—', none: true });
  });
});

describe('a measured duration on a tile', () => {
  const field = (id: string, unit: string) => ({ id, tile_id: 't', name: id, unit, sort_order: 0 }) as never;
  const ev = (at: string, measures: Record<string, number>) =>
    ({ id: at, tile_id: 't', occurred_at: at, tz_offset: 0, measures, note: null }) as LifeEvent;
  const big = (display: string, fields: never[], events: LifeEvent[]) => {
    const v = buildView({ ...tile, span: null, display } as Tile, fields, events, NOW, 0);
    return figureOf(v, v.display, NOW).big;
  };

  it('reads as in the journal, for the last value, a total and an average', () => {
    const events = [ev('2026-12-01T10:00:00Z', { time: 63 }), ev('2026-12-02T10:00:00Z', { time: 90 })];
    expect(big('measure:time', [field('time', 'min')], events)).toBe('1 h 30');
    expect(big('measure:time:sum:month', [field('time', 'min')], events)).toBe('2 h 33');
    expect(big('measure:time:avg:month', [field('time', 'min')], events)).toBe('1 h 17');
    expect(big('measure:time', [field('time', 'h')], [ev('2026-12-01T10:00:00Z', { time: 7.5 })])).toBe('7 h 30');
  });

  it('writes the unit once for several measures, and leaves the other units alone', () => {
    const both = [ev('2026-12-01T10:00:00Z', { a: 63, b: 12.25 })];
    expect(big('measure', [field('a', 'min'), field('b', 'min')], both)).toBe('1 h 03 / 12 min');
    expect(big('measure', [field('a', 'km'), field('b', 'km')], both)).toBe('63 / 12.3 km');
    expect(big('measure', [field('a', 'km')], both)).toBe('63 km');
  });
});
