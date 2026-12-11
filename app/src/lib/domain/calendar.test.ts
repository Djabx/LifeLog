import { describe, expect, it } from 'vitest';
import { addMonth, calendarGrid, dayWeights, futureWeeks, levelScale, monthGrid } from './calendar';
import type { LifeEvent } from '../types';

const ev = (occurred_at: string, ended_at: string | null = null): LifeEvent => ({
  id: occurred_at,
  tracker_id: 't',
  occurred_at,
  ended_at,
  tz_offset: 60,
  measures: null,
  note: null,
  created_at: occurred_at,
  updated_at: occurred_at,
  deleted_at: null,
  device_id: 'd',
});

describe('dayWeights', () => {
  it('counts events per local day', () => {
    const w = dayWeights([ev('2026-11-18T07:00:00Z'), ev('2026-11-18T17:00:00Z'), ev('2026-11-18T23:30:00Z')]);
    // 23:30 UTC is 00:30 the next day in Paris.
    expect(w).toEqual(
      new Map([
        ['2026-11-18', 2],
        ['2026-11-19', 1],
      ]),
    );
  });

  it('weighs periods on the day they end', () => {
    const night = ev('2026-11-17T22:00:00Z', '2026-11-18T06:00:00Z');
    expect(dayWeights([night], () => 8)).toEqual(new Map([['2026-11-18', 8]]));
  });
});

describe('levelScale', () => {
  it('spreads the days between their smallest and largest weight', () => {
    const scale = levelScale([0, 5, 6, 7, 9]);
    expect([0, 5, 6, 7, 8.9, 9].map(scale)).toEqual([0, 1, 2, 3, 4, 4]);
  });

  it('gives full colour when every day weighs the same, and nothing without events', () => {
    expect(levelScale([1, 1])(1)).toBe(4);
    expect(levelScale([])(3)).toBe(0);
  });
});

describe('calendarGrid', () => {
  // Sunday 29 November 2026.
  const today = '2026-11-29';

  it('ends with the current week, Monday first, and labels the months', () => {
    const g = calendarGrid(
      new Map([
        ['2026-11-18', 2],
        ['2026-11-25', 1],
      ]),
      new Set(),
      today,
      9,
    );
    expect(g.columns).toHaveLength(9);
    expect(g.columns[8].map((d) => d.key)).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ]);
    expect(g.columns[0][0].key).toBe('2026-09-28');
    expect(g.columns[8][6].today).toBe(true);
    expect(g.columns[8][2].level).toBe(1);
    expect(g.columns[7][2].level).toBe(4);
    // The 1st of October is in column 0, of November in column 4.
    expect(g.months).toEqual([
      { col: 0, key: '2026-10' },
      { col: 4, key: '2026-11' },
    ]);
  });

  it('pages back in time', () => {
    const g = calendarGrid(new Map(), new Set(), today, 9, 0, undefined, 9);
    expect(g.columns[8][6].key).toBe('2026-09-27');
    expect(g.columns.flat().some((d) => d.today)).toBe(false);
    // And ahead, to later planned days.
    const next = calendarGrid(new Map(), new Set(['2027-01-27']), today, 9, 0, undefined, -9);
    expect(next.columns[0][0].key).toBe('2026-11-30');
    expect(next.columns[8][2]).toMatchObject({ key: '2027-01-27', planned: true, future: true });
  });

  it('labels the first column when the next month is far enough', () => {
    expect(calendarGrid(new Map(), new Set(), '2026-12-20', 6).months).toEqual([
      { col: 0, key: '2026-11' },
      { col: 3, key: '2026-12' },
    ]);
    expect(calendarGrid(new Map(), new Set(), '2026-11-15', 4).months).toEqual([{ col: 1, key: '2026-11' }]);
  });

  it('adds weeks to come with the planned days', () => {
    const planned = new Set(['2026-12-09', '2027-06-01']);
    const ahead = futureWeeks(planned, today);
    expect(ahead).toBe(2);
    const g = calendarGrid(new Map([['2026-12-09', 1]]), planned, today, 4, ahead);
    expect(g.columns).toHaveLength(6);
    const dec9 = g.columns[5][2];
    expect(dec9).toMatchObject({ key: '2026-12-09', future: true, planned: true, level: 0 });
    expect(g.months.at(-1)).toEqual({ col: 4, key: '2026-12' });
  });

  it('shows no week to come without planned days', () => {
    expect(futureWeeks([], today)).toBe(0);
    expect(futureWeeks(['2026-11-29'], today)).toBe(0);
  });
});

describe('monthGrid', () => {
  it('pads the month to whole weeks', () => {
    const days = monthGrid('2026-11', new Map([['2026-11-18', 1]]), new Set(['2026-11-30']), '2026-11-29');
    // November 2026 starts on a Sunday and ends on a Monday: 6 weeks.
    expect(days).toHaveLength(42);
    expect(days.slice(0, 6).every((d) => d === null)).toBe(true);
    expect(days[6]?.key).toBe('2026-11-01');
    expect(days[23]).toMatchObject({ key: '2026-11-18', level: 4 });
    expect(days[35]).toMatchObject({ key: '2026-11-30', future: true, planned: true });
    expect(days[36]).toBeNull();
  });
});

describe('addMonth', () => {
  it('crosses years', () => {
    expect(addMonth('2026-12', 1)).toBe('2027-01');
    expect(addMonth('2026-01', -1)).toBe('2025-12');
  });
});
