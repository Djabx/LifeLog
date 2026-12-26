/**
 * Day totals: what a tile's screens read instead of its entries (ADR 0002). One row per local
 * day that holds entries, so the page holds as many rows as there are days, not entries.
 */
import type { ChartPeriod, LifeEvent, TileField } from '../types';
import { durationOf } from './span';
import { evDay, type FieldSummary, type MeasurePoint } from './stats';
import { nextPeriod, periodKey, previousPeriod } from './time';

/** A measure over one day: how many values, their sum, smallest, largest, and the latest one. */
export interface DayMeasure {
  n: number;
  sum: number;
  min: number;
  max: number;
  last: number;
  /** When the latest value was taken (ms), to find the latest over several days. */
  at: number;
}

export interface DayTotal {
  /** Local day "YYYY-MM-DD" (the end day for a period: a night counts for the morning it ends). */
  day: string;
  count: number;
  /** Total length of the periods ending that day, in hours. */
  hours: number;
  /** By measure id. */
  m: Record<string, DayMeasure>;
}

/** The day totals of entries, oldest day first. */
export function dayTotals(events: readonly LifeEvent[]): DayTotal[] {
  const days = new Map<string, DayTotal>();
  for (const e of events) {
    const key = evDay(e);
    let d = days.get(key);
    if (!d) days.set(key, (d = { day: key, count: 0, hours: 0, m: {} }));
    d.count++;
    d.hours += durationOf(e) / 3_600_000;
    if (!e.measures) continue;
    const at = Date.parse(e.ended_at ?? e.occurred_at);
    for (const [id, v] of Object.entries(e.measures)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const x = d.m[id];
      if (!x) d.m[id] = { n: 1, sum: v, min: v, max: v, last: v, at };
      else {
        x.n++;
        x.sum += v;
        x.min = Math.min(x.min, v);
        x.max = Math.max(x.max, v);
        if (at >= x.at) {
          x.last = v;
          x.at = at;
        }
      }
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** What a day weighs on a chart or the calendar: entries, hours, or the sum of a measure. */
export type DayWeight = 'count' | 'hours' | { field: string };

export function weighDay(d: DayTotal, w: DayWeight): number {
  return w === 'count' ? d.count : w === 'hours' ? d.hours : (d.m[w.field]?.sum ?? 0);
}

/** Totals per period key (the input of `periodSeries`' window). */
export function periodTotals(days: readonly DayTotal[], period: ChartPeriod, w: DayWeight): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of days) {
    const k = periodKey(d.day, period);
    out.set(k, (out.get(k) ?? 0) + weighDay(d, w));
  }
  return out;
}

/** The figures of a period kind (« per week »), for what adds up: entries, hours, glasses. */
export interface PeriodFigures {
  total: number;
  /** The running period. */
  current: number;
  /** The one before; null when nothing had been logged yet. */
  previous: number | null;
  /** Average of the finished periods since the first entry, empty ones included; null without any. */
  average: number | null;
  /** The highest period, the running one included; null without entries. */
  max: number | null;
}

export function periodFigures(
  days: readonly DayTotal[],
  period: ChartPeriod,
  w: DayWeight,
  todayKey: string,
): PeriodFigures {
  // A measure added later on starts with its first value: the periods before do not count as zeros.
  const own = typeof w === 'object' ? days.filter((d) => d.m[w.field]) : days;
  const totals = periodTotals(own, period, w);
  const now = periodKey(todayKey, period);
  const current = totals.get(now) ?? 0;
  const values = [...totals.values()];
  const total = values.reduce((n, v) => n + v, 0);
  const first = own.length ? periodKey(own[0].day, period) : now;
  let finished = 0;
  let sum = 0;
  for (let k = first; k < now; k = nextPeriod(k, period)) {
    finished++;
    sum += totals.get(k) ?? 0;
  }
  return {
    total,
    current,
    previous: finished ? (totals.get(previousPeriod(now, period)) ?? 0) : null,
    average: finished ? sum / finished : null,
    max: values.length ? Math.max(...values) : null,
  };
}

/** The days whose period falls between two inclusive keys. */
export function daysInRange(
  days: readonly DayTotal[],
  period: ChartPeriod,
  firstKey: string,
  lastKey: string,
): DayTotal[] {
  return days.filter((d) => {
    const k = periodKey(d.day, period);
    return k >= firstKey && k <= lastKey;
  });
}

function mergeMeasures(list: (DayMeasure | undefined)[]): DayMeasure | null {
  let out: DayMeasure | null = null;
  for (const x of list) {
    if (!x) continue;
    if (!out) out = { ...x };
    else {
      out.n += x.n;
      out.sum += x.sum;
      out.min = Math.min(out.min, x.min);
      out.max = Math.max(out.max, x.max);
      if (x.at >= out.at) {
        out.last = x.last;
        out.at = x.at;
      }
    }
  }
  return out;
}

/** Last, total, average, min and max of each measure over the days (as `fieldSummaries` over their entries). */
export function fieldSummariesOfDays(fields: TileField[], days: readonly DayTotal[]): FieldSummary[] {
  return fields.map((field) => {
    const x = mergeMeasures(days.map((d) => d.m[field.id]));
    return {
      field,
      last: x ? x.last : null,
      total: x ? x.sum : 0,
      average: x ? x.sum / x.n : null,
      min: x ? x.min : null,
      max: x ? x.max : null,
      count: x ? x.n : 0,
    };
  });
}

/** Average, min and max of a measure per period, aligned on the keys of a series (as `measureSeries`). */
export function measureSeriesOfDays(
  days: readonly DayTotal[],
  fieldId: string,
  period: ChartPeriod,
  keys: string[],
): MeasurePoint[] {
  const byKey = new Map<string, (DayMeasure | undefined)[]>();
  for (const d of days) {
    if (!d.m[fieldId]) continue;
    const k = periodKey(d.day, period);
    const list = byKey.get(k);
    if (list) list.push(d.m[fieldId]);
    else byKey.set(k, [d.m[fieldId]]);
  }
  return keys.map((key) => {
    const x = mergeMeasures(byKey.get(key) ?? []);
    return x
      ? { key, avg: x.sum / x.n, min: x.min, max: x.max, count: x.n }
      : { key, avg: null, min: null, max: null, count: 0 };
  });
}
