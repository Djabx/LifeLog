import type { LifeEvent } from '../types';
import { evDay } from './stats';
import { dayNumber, keyFromDayNumber } from './time';

/** Shade of a day: 0 = nothing, 1 (light) to 4 (full colour). */
export type Level = 0 | 1 | 2 | 3 | 4;

export interface CalendarDay {
  /** Local day "YYYY-MM-DD". */
  key: string;
  level: Level;
  /** After today. */
  future: boolean;
  /** Has a planned event. */
  planned: boolean;
  today: boolean;
}

export interface CalendarGrid {
  /** One column per week, Monday first. */
  columns: CalendarDay[][];
  /** Month labels: the column where each month starts, and the month "YYYY-MM". */
  months: { col: number; key: string }[];
}

/** Weight of each local day: its number of events, or what `weight` gives (a length for periods). */
export function dayWeights(events: LifeEvent[], weight: (e: LifeEvent) => number = () => 1): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) out.set(evDay(e), (out.get(evDay(e)) ?? 0) + weight(e));
  return out;
}

/**
 * Shades relative to the tracker's own range: its quietest day is the lightest, its busiest the
 * darkest. The calendar shows a trend, not values, so the same scale works for 1–2 runs a day,
 * 20 cigarettes or 5 to 9 hours of sleep.
 */
export function levelScale(values: Iterable<number>): (v: number) => Level {
  let min = Infinity;
  let max = 0;
  for (const v of values) {
    if (v <= 0) continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return (v) => {
    if (v <= 0 || max === 0) return 0;
    if (max === min) return 4;
    return (1 + Math.min(3, Math.floor(((v - min) / (max - min)) * 4))) as Level;
  };
}

/** Monday of the week of a day number (days since the epoch, which was a Thursday). */
const mondayOf = (n: number) => n - ((n + 3) % 7);

/** Weeks to show after the current one so the planned days within `max` weeks are visible. */
export function futureWeeks(planned: Iterable<string>, todayKey: string, max = 8): number {
  const monday = mondayOf(dayNumber(todayKey));
  let weeks = 0;
  for (const k of planned) {
    const w = Math.floor((dayNumber(k) - monday) / 7);
    if (w <= max) weeks = Math.max(weeks, w);
  }
  return weeks;
}

function day(
  n: number,
  weights: Map<string, number>,
  planned: Set<string>,
  today: number,
  scale: (v: number) => Level,
): CalendarDay {
  const key = keyFromDayNumber(n);
  return {
    key,
    level: n > today ? 0 : scale(weights.get(key) ?? 0),
    future: n > today,
    planned: planned.has(key),
    today: n === today,
  };
}

/**
 * The overview: `weeks` columns of 7 days ending with the current week, then `ahead` weeks to come.
 * `back` shifts it that many weeks into the past (to page through older years).
 * A month is labelled on the column holding its 1st; the first column gets a label too when the
 * next one leaves room for it.
 */
export function calendarGrid(
  weights: Map<string, number>,
  planned: Set<string>,
  todayKey: string,
  weeks: number,
  ahead = 0,
  scale = levelScale(weights.values()),
  back = 0,
): CalendarGrid {
  const today = dayNumber(todayKey);
  const first = mondayOf(today) - (weeks - 1 + back) * 7;
  const columns: CalendarDay[][] = [];
  const months: { col: number; key: string }[] = [];
  for (let c = 0; c < weeks + ahead; c++) {
    const col: CalendarDay[] = [];
    for (let r = 0; r < 7; r++) col.push(day(first + c * 7 + r, weights, planned, today, scale));
    const start = col.find((d) => d.key.endsWith('-01'));
    if (start) months.push({ col: c, key: start.key.slice(0, 7) });
    columns.push(col);
  }
  if (columns.length && (months[0]?.col ?? Infinity) >= 3)
    months.unshift({ col: 0, key: columns[0][6].key.slice(0, 7) });
  return { columns, months };
}

/** A month "YYYY-MM" as full weeks, Monday first; null for the days of the months around it. */
export function monthGrid(
  month: string,
  weights: Map<string, number>,
  planned: Set<string>,
  todayKey: string,
  scale = levelScale(weights.values()),
): (CalendarDay | null)[] {
  const today = dayNumber(todayKey);
  const first = dayNumber(month + '-01');
  const last = dayNumber(addMonth(month, 1) + '-01') - 1;
  const out: (CalendarDay | null)[] = [];
  for (let n = mondayOf(first); n <= mondayOf(last) + 6; n++)
    out.push(n < first || n > last ? null : day(n, weights, planned, today, scale));
  return out;
}

/** "2026-11" plus `n` months. */
export function addMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
