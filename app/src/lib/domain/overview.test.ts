import { describe, expect, it } from 'vitest';
import type { LifeEvent, Tile, TileField } from '../types';
import { overviewOfTile, overviewRange, totals } from './overview';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const tile = (over: Partial<Tile> = {}) => ({ id: 't', polarity: 'good', display: null, span: null, ...over }) as Tile;
const field = (id: string, unit: string | null) => ({ id, unit, name: id }) as TileField;
let n = 0;
const ev = (day: string, measures: Record<string, number> | null = null, ended?: string | null): LifeEvent => ({
  id: String(++n),
  tile_id: 't',
  occurred_at: day.length === 10 ? `${day}T10:00:00Z` : day,
  ended_at: ended,
  tz_offset: 0,
  measures,
  note: null,
});
const december = overviewRange('month', null, '2026-12-26');
const year = overviewRange('year', '2026', '2026-12-26');

describe('overviewRange', () => {
  it('compares a period in progress with the same elapsed part of the previous one', () => {
    expect(december).toEqual({
      period: 'month',
      key: '2026-12',
      from: '2026-12-01',
      to: '2026-12-26',
      prevFrom: '2026-11-01',
      prevTo: '2026-11-26',
      current: true,
    });
    expect(year).toMatchObject({ from: '2026-01-01', to: '2026-12-26', prevTo: '2025-12-26' });
  });

  it('stops at the end of a shorter month', () => {
    expect(overviewRange('month', null, '2027-03-31').prevTo).toBe('2027-02-28');
    expect(overviewRange('year', null, '2028-02-29').prevTo).toBe('2027-02-28');
  });

  it('takes a finished period whole, and ignores a wrong or future key', () => {
    expect(overviewRange('month', '2026-02', '2026-12-26')).toMatchObject({
      to: '2026-02-28',
      prevTo: '2026-01-31',
      current: false,
    });
    for (const key of ['2027-01', '2026-13', 'x'])
      expect(overviewRange('month', key, '2026-12-26').key).toBe('2026-12');
  });
});

describe('totals', () => {
  it('totals what adds up, or what the tile already totals', () => {
    expect(totals(tile(), field('d', 'km'))).toBe(true);
    expect(totals(tile(), field('w', 'kg'))).toBe(false);
    expect(totals(tile({ display: 'measure:w:sum:week' }), field('w', 'kg'))).toBe(true);
    // Whatever way the unit is written.
    for (const u of ['[mi_i]', 'mi', '{steps}', 'pas', '€']) expect(totals(tile(), field('d', u)), u).toBe(true);
    for (const u of ['[lb_av]', 'bpm', 'furlong']) expect(totals(tile(), field('w', u)), u).toBe(false);
  });

  it('also totals a measure without a unit, unless the tile shows an average', () => {
    expect(totals(tile(), field('x', null))).toBe(true);
    expect(totals(tile({ display: 'measure:x:avg:month' }), field('x', null))).toBe(false);
    // A Lichess tile shows its success rate: its rating does not add up either.
    expect(totals(tile({ display: 'measure:win:avg:month' }), field('rating', null))).toBe(false);
  });
});

describe('overviewOfTile', () => {
  const run = [field('d', 'km'), field('w', 'kg'), field('s', '★')];

  it('counts, totals, compares and finds the records', () => {
    const events = [
      ev('2026-11-03', { d: 4, w: 70 }),
      ev('2026-11-28', { d: 100 }),
      ev('2026-12-02', { d: 5, w: 72, s: 4 }),
      ev('2026-12-09', { d: 14.2, w: 74 }),
      ev('2027-01-05', { d: 50 }),
    ];
    const out = overviewOfTile(tile(), run, events, december, NOW)!;
    expect(out.row).toMatchObject({ count: 2, countDelta: 1, bars: [1, 1, 0, 0, 0], pause: null });
    expect(out.row.measures).toEqual([
      { fieldId: 'd', agg: 'sum', value: 19.2, delta: 15.2 },
      { fieldId: 'w', agg: 'avg', value: 73, delta: 3 },
    ]);
    expect(out.highlights).toEqual([{ tileId: 't', kind: 'record', fieldId: 'd', value: 14.2, day: '2026-12-09' }]);
    expect(out.firstDay).toBe('2026-11-03');
  });

  it('totals a measure without a unit and finds its record, as the statistics do', () => {
    const glasses = [field('g', null)];
    const events = [ev('2026-11-03', { g: 1 }), ev('2026-12-02', { g: 2 }), ev('2026-12-09', { g: 3 })];
    const out = overviewOfTile(tile(), glasses, events, december, NOW)!;
    expect(out.row.measures).toEqual([{ fieldId: 'g', agg: 'sum', value: 5, delta: 4 }]);
    expect(out.highlights).toEqual([{ tileId: 't', kind: 'record', fieldId: 'g', value: 3, day: '2026-12-09' }]);
    const rate = overviewOfTile(tile({ display: 'measure:g:avg:month' }), glasses, events, december, NOW)!;
    expect(rate.row.measures[0]).toMatchObject({ agg: 'avg', value: 2.5 });
  });

  it('compares nothing with a time before the tile had entries', () => {
    const out = overviewOfTile(tile(), run, [ev('2026-12-02', { d: 5 })], december, NOW)!;
    expect(out.row.countDelta).toBeNull();
    expect(out.row.measures[0].delta).toBeNull();
    expect(out.highlights).toEqual([]);
  });

  it('is left out with nothing in either period', () => {
    expect(overviewOfTile(tile(), [], [ev('2026-03-02')], december, NOW)).toBeNull();
    expect(overviewOfTile(tile(), [], [], december, NOW)).toBeNull();
  });

  it('finds the longest break from a bad habit', () => {
    const events = [ev('2026-11-20'), ev('2026-12-08'), ev('2026-12-21')];
    const out = overviewOfTile(tile({ polarity: 'bad' }), [], events, december, NOW)!;
    expect(out.row.pause).toEqual({ days: 12, from: '2026-12-09', to: '2026-12-20' });
    expect(out.highlights).toEqual([{ tileId: 't', kind: 'pause', days: 12, from: '2026-12-09', to: '2026-12-20' }]);
  });

  it('ends a break where a running period starts', () => {
    const events = [ev('2026-12-01T10:00:00Z', null, '2026-12-01T11:00:00Z'), ev('2026-12-10T10:00:00Z', null, null)];
    const out = overviewOfTile(tile({ span: 1, polarity: 'bad' }), [], events, december, NOW)!;
    expect(out.row.pause).toEqual({ days: 8, from: '2026-12-02', to: '2026-12-09' });
  });

  it('averages periods and leaves the running one out', () => {
    const events = [
      ev('2026-11-10T23:00:00Z', null, '2026-11-11T06:00:00Z'),
      ev('2026-12-01T23:00:00Z', null, '2026-12-02T07:00:00Z'),
      ev('2026-12-02T23:00:00Z', null, '2026-12-03T08:00:00Z'),
      ev('2026-12-26T11:00:00Z', null, null),
    ];
    const out = overviewOfTile(tile({ span: 1 }), [], events, december, NOW)!;
    expect(out.row).toMatchObject({ count: 2, avgMs: 8.5 * 3_600_000, avgDelta: 1.5 * 3_600_000 });
    expect(out.row.bars[0]).toBe(8.5);
    expect(out.highlights).toEqual([{ tileId: 't', kind: 'longest', ms: 9 * 3_600_000, day: '2026-12-03' }]);
  });

  it('names the biggest month of a year', () => {
    const events = ['2026-03-01', '2026-06-01', '2026-06-02', '2026-06-03', '2027-02-01'].map((d) => ev(d));
    const out = overviewOfTile(tile(), [], events, year, NOW)!;
    expect(out.row.count).toBe(4);
    expect(out.highlights).toEqual([{ tileId: 't', kind: 'month', month: '2026-06', count: 3 }]);
  });
});
