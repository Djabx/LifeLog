import type { ChartPeriod } from '../types';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Local day "YYYY-MM-DD" of an instant, for an offset in minutes. */
export function dayKey(ms: number, tzOffset: number): string {
  return keyFromDayNumber(Math.floor((ms + tzOffset * MINUTE) / DAY));
}

// Days are looked up thousands of times per refresh (every event, several times): the
// strings are cached per day instead of going through a Date each time.
const keys = new Map<number, string>();
const numbers = new Map<string, number>();

/** Day number (integer) of a "YYYY-MM-DD" key (days since the epoch). */
export function dayNumber(key: string): number {
  let n = numbers.get(key);
  if (n === undefined) numbers.set(key, (n = Math.round(Date.parse(key + 'T00:00:00Z') / DAY)));
  return n;
}

export function keyFromDayNumber(n: number): string {
  let k = keys.get(n);
  if (k === undefined) keys.set(n, (k = new Date(n * DAY).toISOString().slice(0, 10)));
  return k;
}

/** Period key from a day key: day, ISO week (Monday), month. */
export function periodKey(day: string, period: ChartPeriod): string {
  if (period === 'day') return day;
  if (period === 'year') return day.slice(0, 4);
  if (period === 'month') return day.slice(0, 7);
  const n = dayNumber(day);
  const weekday = (new Date(n * DAY).getUTCDay() + 6) % 7; // lundi = 0
  return keyFromDayNumber(n - weekday);
}

/** Previous period (key). */
export function previousPeriod(key: string, period: ChartPeriod): string {
  if (period === 'year') return String(Number(key) - 1);
  if (period === 'day') return keyFromDayNumber(dayNumber(key) - 1);
  if (period === 'week') return keyFromDayNumber(dayNumber(key) - 7);
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/** The period after `key`: the next day, week, month or year. */
export function nextPeriod(key: string, period: ChartPeriod): string {
  if (period === 'year') return String(Number(key) + 1);
  if (period === 'day') return keyFromDayNumber(dayNumber(key) + 1);
  if (period === 'week') return keyFromDayNumber(dayNumber(key) + 7);
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}

/** Adds calendar months (31 January + 1 month = end of February). */
export function addMonths(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/** Calendar breakdown of an interval: years, months, days, hours, minutes, seconds. */
export interface Breakdown {
  years: number;
  months: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  totalDays: number;
}

export function breakdown(from: number, to: number): Breakdown {
  const span = Math.max(0, to - from);
  let months = 0;
  while (addMonths(from, months + 1) <= to) months++;
  const afterMonths = addMonths(from, months);
  let rest = Math.max(0, to - afterMonths);
  const days = Math.floor(rest / DAY);
  rest -= days * DAY;
  const hours = Math.floor(rest / HOUR);
  rest -= hours * HOUR;
  const minutes = Math.floor(rest / MINUTE);
  rest -= minutes * MINUTE;
  return {
    years: Math.floor(months / 12),
    months: months % 12,
    days,
    hours,
    minutes,
    seconds: Math.floor(rest / 1000),
    totalDays: Math.floor(span / DAY),
  };
}
