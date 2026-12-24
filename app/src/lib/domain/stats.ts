import type { ChartPeriod, LifeEvent, Period, Tile, TileField } from '../types';
import { durationOf, isSpan } from './span';
import { DAY, addMonths, dayKey, dayNumber, keyFromDayNumber, nextPeriod, periodKey, previousPeriod } from './time';

export interface Gap {
  from: number;
  to: number;
  /** Current gap (up to now). */
  current: boolean;
}

export interface TileStats {
  count: number;
  lastAt: number | null;
  /** Start of the current gap (last event, or the tile's creation). */
  currentGapFrom: number;
  longestGap: Gap | null;
  gaps: Gap[];
  currentStreak: number;
  longestStreak: number;
  today: number;
  thisWeek: number;
  thisMonth: number;
  thisYear: number;
  /** Counts per local day "YYYY-MM-DD". */
  perDay: Map<string, number>;
}

/** When an event happened: its end for a period (a night counts for the morning it ends). */
const times = new WeakMap<LifeEvent, number>();
const evMs = (e: LifeEvent) => {
  let ms = times.get(e);
  if (ms === undefined) times.set(e, (ms = Date.parse(e.ended_at ?? e.occurred_at)));
  return ms;
};
export const evDay = (e: LifeEvent) => dayKey(evMs(e), e.tz_offset);

/** Statistics of a tile. `events`: non-deleted, in any order. */
export function computeStats(tile: Tile, events: LifeEvent[], now: number, tzOffset: number): TileStats {
  const sorted = [...events].sort((a, b) => evMs(a) - evMs(b));
  const stamps = sorted.map(evMs);
  const created = Date.parse(tile.created_at);

  // Gaps between consecutive events (and since creation if it precedes the first one).
  const gaps: Gap[] = [];
  let prev: number | null = stamps.length && created < stamps[0] ? created : null;
  for (const t of stamps) {
    if (prev !== null && t > prev) gaps.push({ from: prev, to: t, current: false });
    prev = t;
  }
  const currentGapFrom = stamps.length ? stamps[stamps.length - 1] : created;
  if (now > currentGapFrom) gaps.push({ from: currentGapFrom, to: now, current: true });
  const longestGap = gaps.reduce<Gap | null>((m, g) => (!m || g.to - g.from > m.to - m.from ? g : m), null);

  // Counts per local day.
  const perDay = new Map<string, number>();
  for (const e of sorted) perDay.set(evDay(e), (perDay.get(evDay(e)) ?? 0) + 1);

  // Runs of consecutive days.
  const days = [...perDay.keys()].map(dayNumber).sort((a, b) => a - b);
  let longestStreak = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
  }
  const todayKey = dayKey(now, tzOffset);
  const todayN = dayNumber(todayKey);
  let currentStreak = 0;
  // The run is still in progress if the last day is today or yesterday.
  let cursor = perDay.has(todayKey) ? todayN : todayN - 1;
  while (perDay.has(keyFromDayNumber(cursor))) {
    currentStreak++;
    cursor--;
  }

  const count = (p: ChartPeriod) => countInPeriod(sorted, periodKey(todayKey, p), p);

  return {
    count: sorted.length,
    lastAt: stamps.length ? stamps[stamps.length - 1] : null,
    currentGapFrom,
    longestGap,
    gaps,
    currentStreak,
    longestStreak,
    today: count('day'),
    thisWeek: count('week'),
    thisMonth: count('month'),
    thisYear: count('year'),
    perDay,
  };
}

export function countInPeriod(events: LifeEvent[], key: string, period: ChartPeriod): number {
  let n = 0;
  for (const e of events) if (periodKey(evDay(e), period) === key) n++;
  return n;
}

/**
 * Counts of N consecutive periods, from the oldest to the newest.
 * offset = number of windows of N periods to go back (0: the window ends on the current period).
 * A negative offset goes ahead, to the periods of planned events.
 */
export function periodSeries(
  events: LifeEvent[],
  period: ChartPeriod,
  n: number,
  now: number,
  tzOffset: number,
  offset = 0,
  /** What an event weighs: 1 by default (a count), or its length for instance. */
  weight: (e: LifeEvent) => number = () => 1,
  /** Periods shown after the current one (to see what is planned). */
  lead = 0,
): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of events) {
    const k = periodKey(evDay(e), period);
    counts.set(k, (counts.get(k) ?? 0) + weight(e));
  }
  return periodWindow(counts, period, n, now, tzOffset, offset, lead);
}

/** The window of `periodSeries` over totals already summed per period key (see `periodTotals`). */
export function periodWindow(
  counts: ReadonlyMap<string, number>,
  period: ChartPeriod,
  n: number,
  now: number,
  tzOffset: number,
  offset = 0,
  lead = 0,
): { key: string; count: number }[] {
  const out: { key: string; count: number }[] = [];
  let k = periodKey(dayKey(now, tzOffset), period);
  for (let i = 0; i < lead - offset * n; i++) k = nextPeriod(k, period);
  for (let i = 0; i < offset * n - lead; i++) k = previousPeriod(k, period);
  for (let i = 0; i < n; i++) {
    out.unshift({ key: k, count: counts.get(k) ?? 0 });
    k = previousPeriod(k, period);
  }
  return out;
}

/**
 * How many periods after the current one hold planned events, up to `max`: the chart shows
 * them by default, so a year with concerts booked in March shows that March.
 */
export function leadPeriods(
  upcoming: LifeEvent[],
  period: ChartPeriod,
  now: number,
  tzOffset: number,
  max: number,
): number {
  let last = '';
  for (const e of upcoming) {
    const k = periodKey(evDay(e), period);
    if (k > last) last = k;
  }
  let k = periodKey(dayKey(now, tzOffset), period);
  let n = 0;
  while (n < max && k < last) {
    k = nextPeriod(k, period);
    n++;
  }
  return n;
}

// ---------- goals ----------

export interface GoalStatus {
  kind: 'max' | 'min';
  target: number;
  period: Period;
  current: number;
  /** max: still under the limit; min: goal already reached. */
  met: boolean;
  /** Consecutive finished periods where the goal was met. */
  streak: number;
  bestStreak: number;
  /** The last finished period missed the goal (min: not reached; max: exceeded). A « min » goal is back on track as soon as something was done in the running period. */
  lapsed: boolean;
  /** What target and current count: events, or minutes of periods (span tiles). */
  unit: 'count' | 'minutes';
}

export function goalStatus(tile: Tile, events: LifeEvent[], now: number, tzOffset: number): GoalStatus | null {
  const { goal_kind: kind, goal_count: target, goal_period: period } = tile;
  if (!kind || target === null || target === undefined || !period) return null;
  const minutes = isSpan(tile);
  const counts = new Map<string, number>();
  for (const e of events) {
    const k = periodKey(evDay(e), period);
    counts.set(k, (counts.get(k) ?? 0) + (minutes ? Math.round(durationOf(e) / 60_000) : 1));
  }
  const ok = (n: number) => (kind === 'max' ? n <= target : n >= target);
  const currentKey = periodKey(dayKey(now, tzOffset), period);
  const current = counts.get(currentKey) ?? 0;

  // Finished periods, since the tile's creation (or the first event).
  const created = Date.parse(tile.created_at);
  const first = events.reduce((m, e) => Math.min(m, evMs(e)), created);
  const startKey = periodKey(dayKey(first, tzOffset), period);
  const keys: string[] = [];
  let k = previousPeriod(currentKey, period);
  while (k >= startKey && keys.length < 5000) {
    keys.unshift(k);
    k = previousPeriod(k, period);
  }
  let bestStreak = 0;
  let run = 0;
  for (const key of keys) {
    run = ok(counts.get(key) ?? 0) ? run + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
  }
  return {
    kind,
    target,
    period,
    current,
    met: ok(current),
    streak: run,
    bestStreak,
    lapsed: keys.length > 0 && run === 0 && !(kind === 'min' && current > 0),
    unit: minutes ? 'minutes' : 'count',
  };
}

// ---------- measures ----------

export interface FieldSummary {
  field: TileField;
  last: number | null;
  total: number;
  average: number | null;
  min: number | null;
  max: number | null;
  count: number;
}

export function fieldSummaries(fields: TileField[], events: readonly LifeEvent[]): FieldSummary[] {
  const sorted = [...events].sort((a, b) => evMs(a) - evMs(b));
  return fields.map((field) => {
    const values = sorted
      .map((e) => e.measures?.[field.id])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const total = values.reduce((s, v) => s + v, 0);
    return {
      field,
      last: values.length ? values[values.length - 1] : null,
      total,
      average: values.length ? total / values.length : null,
      min: values.length ? Math.min(...values) : null,
      max: values.length ? Math.max(...values) : null,
      count: values.length,
    };
  });
}

/** Events whose period (in the sense of `period`) falls between two inclusive keys. */
export function eventsInRange(
  events: LifeEvent[],
  period: ChartPeriod,
  firstKey: string,
  lastKey: string,
): LifeEvent[] {
  return events.filter((e) => {
    const k = periodKey(evDay(e), period);
    return k >= firstKey && k <= lastKey;
  });
}

export interface MeasurePoint {
  key: string;
  /** Average of the period's values, null if there are none. */
  avg: number | null;
  min: number | null;
  max: number | null;
  count: number;
}

/** Average of a measure per period, aligned on the keys of a series of periods. */
export function measureSeries(
  events: LifeEvent[],
  fieldId: string,
  period: ChartPeriod,
  keys: string[],
): MeasurePoint[] {
  const byKey = new Map<string, number[]>();
  for (const e of events) {
    const v = e.measures?.[fieldId];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const k = periodKey(evDay(e), period);
    const list = byKey.get(k);
    if (list) list.push(v);
    else byKey.set(k, [v]);
  }
  return keys.map((key) => {
    const values = byKey.get(key) ?? [];
    if (!values.length) return { key, avg: null, min: null, max: null, count: 0 };
    return {
      key,
      avg: values.reduce((s, v) => s + v, 0) / values.length,
      min: Math.min(...values),
      max: Math.max(...values),
      count: values.length,
    };
  });
}
