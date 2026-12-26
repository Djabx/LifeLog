import { describe, expect, it } from 'vitest';
import type { LifeEvent, TileField } from '../types';
import {
  dayTotals,
  daysInRange,
  fieldSummariesOfDays,
  measureSeriesOfDays,
  periodFigures,
  periodTotals,
  weighDay,
} from './days';
import { fieldSummaries, measureSeries, periodSeries, periodWindow } from './stats';

let n = 0;
const ev = (at: string, measures: Record<string, number> | null = null, ended_at: string | null = null): LifeEvent => ({
  id: String(n++),
  tile_id: 't',
  occurred_at: at,
  tz_offset: 60,
  measures,
  note: null,
  ended_at,
});
const field = (id: string): TileField => ({
  id,
  tile_id: 't',
  name: id,
  unit: null,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  deleted_at: null,
  device_id: '',
});

const events = [
  ev('2026-03-02T08:00:00Z', { km: 5 }),
  ev('2026-03-02T18:00:00Z', { km: 10, kcal: 700 }),
  ev('2026-03-03T08:00:00Z', { km: 3 }),
  ev('2026-03-10T08:00:00Z'),
  ev('2026-04-01T22:00:00Z', null, '2026-04-02T06:30:00Z'),
  ev('2026-04-05T09:00:00Z', { km: Number.NaN }),
];
const days = dayTotals(events);
const km = field('km');
const kcal = field('kcal');

describe('day totals', () => {
  it('counts each local day once, a period on the day it ends', () => {
    expect(days.map((d) => [d.day, d.count])).toEqual([
      ['2026-03-02', 2],
      ['2026-03-03', 1],
      ['2026-03-10', 1],
      ['2026-04-02', 1],
      ['2026-04-05', 1],
    ]);
    expect(days[3].hours).toBeCloseTo(8.5);
    expect(days[0].m.km).toMatchObject({ n: 2, sum: 15, min: 5, max: 10, last: 10 });
    expect(days[4].m).toEqual({});
  });

  it('weighs a day by entries, hours or a measure', () => {
    expect(weighDay(days[0], 'count')).toBe(2);
    expect(weighDay(days[0], { field: 'km' })).toBe(15);
    expect(weighDay(days[2], { field: 'km' })).toBe(0);
    expect(weighDay(days[3], 'hours')).toBeCloseTo(8.5);
  });

  it('gives the same charts and summaries as the entries', () => {
    const now = Date.parse('2026-04-20T12:00:00Z');
    for (const period of ['day', 'week', 'month', 'year'] as const) {
      const fromEvents = periodSeries(events, period, 8, now, 60);
      const fromDays = periodWindow(periodTotals(days, period, 'count'), period, 8, now, 60);
      expect(fromDays).toEqual(fromEvents);
      const keys = fromEvents.map((d) => d.key);
      for (const f of [km, kcal])
        expect(measureSeriesOfDays(days, f.id, period, keys)).toEqual(measureSeries(events, f.id, period, keys));
    }
    expect(fieldSummariesOfDays([km, kcal], days)).toEqual(fieldSummaries([km, kcal], events));
    expect(fieldSummariesOfDays([km], [])).toEqual(fieldSummaries([km], []));
    expect(daysInRange(days, 'month', '2026-04', '2026-04').map((d) => d.day)).toEqual(['2026-04-02', '2026-04-05']);
  });
});

describe('period figures', () => {
  // 3 entries in the week of March 2, 1 in that of March 9, 2 in that of March 30.
  it('counts the running, previous, average and highest periods', () => {
    expect(periodFigures(days, 'month', 'count', '2026-04-10')).toEqual({
      total: 6,
      current: 2,
      previous: 4,
      average: 4,
      max: 4,
    });
    // The empty weeks between count as zeros: (3 + 1 + 0 + 0 + 2) / 5.
    expect(periodFigures(days, 'week', 'count', '2026-04-07')).toEqual({
      total: 6,
      current: 0,
      previous: 2,
      average: 6 / 5,
      max: 3,
    });
  });

  it('sums a measure, from its first value on', () => {
    const later = dayTotals([ev('2026-01-05T08:00:00Z'), ...events]);
    expect(periodFigures(later, 'month', { field: 'km' }, '2026-04-10')).toEqual({
      total: 18,
      current: 0,
      previous: 18,
      average: 18,
      max: 18,
    });
  });

  it('has nothing to compare in the first period, nor without entries', () => {
    expect(periodFigures(days, 'year', 'count', '2026-04-10')).toMatchObject({ previous: null, average: null, max: 6 });
    expect(periodFigures([], 'week', 'count', '2026-04-10')).toEqual({
      total: 0,
      current: 0,
      previous: null,
      average: null,
      max: null,
    });
  });
});
