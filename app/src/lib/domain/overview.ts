/**
 * The month and year overview across tiles (ADR 0085): for each tile, what happened in a period,
 * what had happened at the same point of the previous one, and what stands out. The database
 * worker computes it one tile at a time.
 */
import type { LifeEvent, Tile, TileField } from '../types';
import { parseDisplay } from './display';
import { isRating } from './rating';
import { durationOf, isSpan } from './span';
import { evDay } from './stats';
import { dayKey, dayNumber, keyFromDayNumber, nextPeriod, previousPeriod } from './time';

export type OverviewPeriod = 'month' | 'year';

/** Days of a period and of the one it is compared with, both inclusive. */
export interface OverviewRange {
  period: OverviewPeriod;
  /** « 2026-12 » or « 2026 ». */
  key: string;
  from: string;
  /** Last day looked at: today while the period is in progress. */
  to: string;
  prevFrom: string;
  prevTo: string;
  current: boolean;
}

const firstDay = (key: string) => (key.length === 4 ? `${key}-01-01` : `${key}-01`);
const lastDay = (key: string, period: OverviewPeriod) =>
  keyFromDayNumber(dayNumber(firstDay(nextPeriod(key, period))) - 1);

/** The range of a period, the current one when `key` is missing, malformed or ahead. */
export function overviewRange(period: OverviewPeriod, key: string | null, today: string): OverviewRange {
  const now = today.slice(0, period === 'year' ? 4 : 7);
  const valid = key && (period === 'year' ? /^\d{4}$/ : /^\d{4}-(0[1-9]|1[0-2])$/).test(key) && key <= now;
  const k = valid ? key : now;
  const prev = previousPeriod(k, period);
  const current = k === now;
  let prevTo = lastDay(prev, period);
  if (current) {
    // The same elapsed part: the same day of the month (and month of the year), or the last one that exists.
    const same = period === 'year' ? prev + today.slice(4) : prev + today.slice(7);
    const end = same.slice(0, 7);
    const limit = lastDay(end, 'month');
    prevTo = same > limit ? limit : same;
  }
  return {
    period,
    key: k,
    from: firstDay(k),
    to: current ? today : lastDay(k, period),
    prevFrom: firstDay(prev),
    prevTo,
    current,
  };
}

/** Units whose values add up over a period. Weights, rates and scores do not. */
const ADDITIVE = new Set(
  ['km', 'm', 'cm', '[mi_i]', 'mi', 'h', 'min', 's', 'L', 'cL', 'mL', 'kcal', 'kJ', '{EUR}', '{USD}'].concat(
    ['steps', 'glass', 'cigarette', 'page', 'rep'].map((u) => `{${u}}`),
  ),
);

export function adds(tile: Pick<Tile, 'display'>, field: Pick<TileField, 'id' | 'unit'>): boolean {
  const d = parseDisplay(tile.display);
  if (d?.field === field.id && d.agg === 'sum') return true;
  return !!field.unit && ADDITIVE.has(field.unit);
}

/**
 * Whether the statistics tab totals a measure. Unlike the overview, it also totals a measure without
 * a unit (« glasses »): what does not add up mostly has one. Not on a tile that shows an average,
 * though (a success rate): its other measures (a rating) are of the same kind.
 */
export function totals(tile: Pick<Tile, 'display'>, field: Pick<TileField, 'id' | 'unit'>): boolean {
  if (adds(tile, field)) return true;
  return !field.unit && parseDisplay(tile.display)?.agg !== 'avg';
}

export interface OverviewMeasure {
  fieldId: string;
  agg: 'sum' | 'avg';
  value: number;
  /** The difference with the previous period, null when it has no value to compare with. */
  delta: number | null;
}

export type Highlight = { tileId: string } & (
  | { kind: 'record'; fieldId: string; value: number; day: string }
  | { kind: 'longest'; ms: number; day: string }
  | { kind: 'pause'; days: number; from: string; to: string }
  | { kind: 'month'; month: string; count: number }
);

export interface OverviewRow {
  tileId: string;
  count: number;
  /** The difference in count, null when the tile had no entry yet back then. */
  countDelta: number | null;
  /** Span tiles: average length of the periods, and its difference. */
  avgMs: number | null;
  avgDelta: number | null;
  measures: OverviewMeasure[];
  /** Entries per 7-day block of the month, or per month of the year (average hours for periods). */
  bars: number[];
  /** Bad habits: the longest run of days without an entry. */
  pause: { days: number; from: string; to: string } | null;
}

const mean = (list: number[]) => (list.length ? list.reduce((s, n) => s + n, 0) / list.length : null);

function bucketCount(r: OverviewRange): number {
  return r.period === 'year' ? 12 : Math.ceil(Number(lastDay(r.key, 'month').slice(8)) / 7);
}
const bucketOf = (r: OverviewRange, day: string) =>
  r.period === 'year' ? Number(day.slice(5, 7)) - 1 : Math.floor((Number(day.slice(8)) - 1) / 7);

/** The longest run of days without any of `days` (sorted), between `from` and `to`. */
function longestPause(days: string[], from: string, to: string): OverviewRow['pause'] {
  let start = dayNumber(from);
  let best: OverviewRow['pause'] = null;
  const end = dayNumber(to);
  for (const n of [...days.map(dayNumber), end + 1]) {
    const length = n - start;
    if (length >= 2 && (!best || length > best.days))
      best = { days: length, from: keyFromDayNumber(start), to: keyFromDayNumber(n - 1) };
    start = n + 1;
  }
  return best;
}

/**
 * One tile's part of the overview, or null when it has nothing in either period.
 * `events`: the tile's entries, in any order; planned ones and running periods are ignored.
 */
export function overviewOfTile(
  tile: Tile,
  fields: TileField[],
  events: readonly LifeEvent[],
  r: OverviewRange,
  now: number,
): { row: OverviewRow; highlights: Highlight[]; firstDay: string } | null {
  const span = isSpan(tile);
  let first: string | null = null;
  const here: { e: LifeEvent; day: string }[] = [];
  const before: LifeEvent[] = [];
  /** First day of a period still running: a break ends there. */
  let running: string | null = null;
  for (const e of events) {
    if (Date.parse(e.occurred_at) > now) continue;
    if (span && (!e.ended_at || Date.parse(e.ended_at) > now)) {
      const started = dayKey(Date.parse(e.occurred_at), e.tz_offset);
      if (!running || started < running) running = started;
      continue;
    }
    const day = evDay(e);
    if (!first || day < first) first = day;
    if (day >= r.from && day <= r.to) here.push({ e, day });
    else if (day >= r.prevFrom && day <= r.prevTo) before.push(e);
  }
  if (!first || (!here.length && !before.length)) return null;
  here.sort((a, b) => a.day.localeCompare(b.day));
  const comparable = first <= r.prevTo;

  const lengths = (list: LifeEvent[]) => list.map(durationOf).filter((ms) => ms > 0);
  const avgMs = span ? mean(lengths(here.map((x) => x.e))) : null;
  const avgBefore = span ? mean(lengths(before)) : null;

  const valuesOf = (list: LifeEvent[], id: string) =>
    list.map((e) => e.measures?.[id]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const measures: OverviewMeasure[] = [];
  for (const f of fields) {
    if (isRating(f)) continue;
    const agg = adds(tile, f) ? 'sum' : 'avg';
    const total = (list: number[]) => (agg === 'sum' ? list.reduce((s, n) => s + n, 0) : mean(list));
    const mine = valuesOf(
      here.map((x) => x.e),
      f.id,
    );
    if (!mine.length) continue;
    const old = valuesOf(before, f.id);
    const value = total(mine)!;
    measures.push({
      fieldId: f.id,
      agg,
      value,
      delta: comparable && (old.length || agg === 'sum') ? value - total(old)! : null,
    });
  }

  const bars = Array.from({ length: bucketCount(r) }, () => 0);
  const perBucket = bars.map(() => [] as number[]);
  for (const { e, day } of here) {
    const i = bucketOf(r, day);
    if (span) perBucket[i].push(durationOf(e) / 3_600_000);
    else bars[i]++;
  }
  if (span) perBucket.forEach((list, i) => (bars[i] = mean(list) ?? 0));

  const bad = tile.polarity === 'bad';
  const pause = bad
    ? longestPause(
        here.map((x) => x.day),
        first > r.from ? first : r.from,
        running && running <= r.to ? keyFromDayNumber(dayNumber(running) - 1) : r.to,
      )
    : null;

  const highlights: Highlight[] = [];
  const tileId = tile.id;
  if (pause) highlights.push({ tileId, kind: 'pause', ...pause });
  if (!bad && here.length >= 2) {
    const field = measures.find((m) => m.agg === 'sum')?.fieldId;
    let best: { value: number; day: string } | null = null;
    for (const { e, day } of here) {
      const value = field ? e.measures?.[field] : span ? durationOf(e) : undefined;
      if (value && (!best || value > best.value)) best = { value, day };
    }
    if (best)
      highlights.push(
        field
          ? { tileId, kind: 'record', fieldId: field, ...best }
          : { tileId, kind: 'longest', ms: best.value, day: best.day },
      );
  }
  if (!bad && !span && r.period === 'year') {
    const max = Math.max(...bars);
    if (max >= 3 && bars.filter((n) => n > 0).length >= 2)
      highlights.push({
        tileId,
        kind: 'month',
        month: `${r.key}-${String(bars.indexOf(max) + 1).padStart(2, '0')}`,
        count: max,
      });
  }

  return {
    row: {
      tileId,
      count: here.length,
      countDelta: comparable ? here.length - before.length : null,
      avgMs,
      avgDelta: avgMs !== null && avgBefore !== null ? avgMs - avgBefore : null,
      measures,
      bars,
      pause,
    },
    highlights,
    firstDay: first,
  };
}

export interface Overview {
  range: OverviewRange;
  rows: OverviewRow[];
  highlights: Highlight[];
  /** There are entries before this period. */
  hasOlder: boolean;
}
