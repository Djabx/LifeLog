import { describe, expect, it } from 'vitest';
import type { LifeEvent, TileField } from '../types';
import { dayTotals, daysInRange, fieldSummariesOfDays, measureSeriesOfDays, periodTotals, weighDay } from './days';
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
