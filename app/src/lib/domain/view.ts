import { resolveDisplay, type Display } from './display';
import {
  computeStats,
  goalStatus,
  fieldSummaries,
  evDay,
  type FieldSummary,
  type GoalStatus,
  type TrackerStats,
} from './stats';
import { achievements, type Achievement } from './achievements';
import { needsCompletion } from './planned';
import { isSpan, spanStats, type SpanStats } from './span';
import { dayKey, periodKey } from './time';
import type { LifeEvent, Tracker, TrackerField } from '../types';

/** How many recent entries a measure tile draws its curve from. */
export const RECENT = 12;

/**
 * What a tile needs from the entries beyond the statistics, worked out for the tile's own
 * display choice. It lets the home screen draw every tile without holding any entry.
 */
export interface Digest {
  /** « measure » tiles: the last entries that carry the displayed measures, oldest first. */
  recent: LifeEvent[];
  /** « measure » tiles that total a period: the total of the current one. */
  sum: number | null;
  /** « measure » tiles that average a period (a success rate): the average of the current one, null when it has no entry. */
  avg: number | null;
  /** « avg » tiles: the summary of the first measure. */
  summary: FieldSummary | null;
  /** Time of the first entry (null: none). */
  firstAt: number | null;
}

export interface TrackerView {
  tracker: Tracker;
  fields: TrackerField[];
  /** Past events only: everything that already happened (stats, charts, history). Empty in a summary. */
  events: LifeEvent[];
  /** Planned events, still in the future, soonest first. They join `events` once their time comes. */
  upcoming: LifeEvent[];
  /** Past planned events still missing their measures, oldest first. */
  todo: LifeEvent[];
  /** Span trackers: the period started and not ended yet. */
  running: LifeEvent | null;
  /** Span trackers: lengths and times of the periods. */
  span: SpanStats | null;
  stats: TrackerStats;
  goal: GoalStatus | null;
  achievements: Achievement[];
  /** What the tile shows big: the user's choice, or the automatic one. */
  display: Display;
  /** The figures of `display` that come from the entries. */
  digest: Digest;
}

/** The last entries carrying any of `fields`, oldest first. */
export function measuredEvents(events: readonly LifeEvent[], fields: readonly TrackerField[]): LifeEvent[] {
  return events
    .filter((e) => e.measures && fields.some((f) => e.measures![f.id] !== undefined))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    .slice(-RECENT);
}

/** The measures a display choice reads: the chosen one, or all of them. */
export function displayFields(d: Display, fields: TrackerField[]): TrackerField[] {
  return d.field ? fields.filter((f) => f.id === d.field) : fields;
}

/** Total of a measure over the period of `now`. */
export function periodSum(
  events: readonly LifeEvent[],
  fieldId: string,
  period: NonNullable<Display['period']>,
  now: number,
  tz: number,
): number {
  const key = periodKey(dayKey(now, tz), period);
  let total = 0;
  for (const e of events) if (periodKey(evDay(e), period) === key) total += e.measures?.[fieldId] ?? 0;
  return total;
}

/** Average of a measure over the period of `now`, over the entries that carry it (null: none yet). */
export function periodAvg(
  events: readonly LifeEvent[],
  fieldId: string,
  period: NonNullable<Display['period']>,
  now: number,
  tz: number,
): number | null {
  const key = periodKey(dayKey(now, tz), period);
  let total = 0;
  let n = 0;
  for (const e of events) {
    const v = e.measures?.[fieldId];
    if (v !== undefined && periodKey(evDay(e), period) === key) {
      total += v;
      n++;
    }
  }
  return n ? total / n : null;
}

export function digestOf(
  events: readonly LifeEvent[],
  fields: TrackerField[],
  display: Display,
  spanTracker: boolean,
  now: number,
  tz: number,
): Digest {
  let firstAt: number | null = null;
  for (const e of events) {
    const at = Date.parse(e.occurred_at);
    if (firstAt === null || at < firstAt) firstAt = at;
  }
  const own = displayFields(display, fields);
  const measure = display.kind === 'measure' && own[0];
  return {
    recent: measure ? measuredEvents(events, own) : [],
    sum:
      measure && display.agg === 'sum' && display.period ? periodSum(events, own[0].id, display.period, now, tz) : null,
    avg:
      measure && display.agg === 'avg' && display.period ? periodAvg(events, own[0].id, display.period, now, tz) : null,
    summary: display.kind === 'avg' && !spanTracker && fields[0] ? fieldSummaries([fields[0]], events)[0] : null,
    firstAt,
  };
}

/**
 * The view of a tracker at a given time, from its entries (all of them, planned ones included).
 * `keep` leaves some entries out (the origins switched off in the statistics).
 */
export function buildView(
  tracker: Tracker,
  fields: TrackerField[],
  all: readonly LifeEvent[],
  now: number,
  tz: number,
  keep?: (e: LifeEvent) => boolean,
): TrackerView {
  const events: LifeEvent[] = [];
  const upcoming: LifeEvent[] = [];
  const spans = isSpan(tracker);
  let running: LifeEvent | null = null;
  for (const e of all) {
    if (keep && !keep(e)) continue;
    if (Date.parse(e.occurred_at) > now) upcoming.push(e);
    // A period without an end, or whose planned end is still ahead, is running: it counts once it ends.
    else if (spans && (!e.ended_at || Date.parse(e.ended_at) > now)) {
      if (!running || e.occurred_at > running.occurred_at) running = e;
    } else events.push(e);
  }
  upcoming.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const todo = events
    .filter((e) => needsCompletion(e, fields, now))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const stats = computeStats(tracker, events, now, tz);
  const goal = goalStatus(tracker, events, now, tz);
  const display = resolveDisplay(tracker, fields, events, upcoming.length > 0);
  return {
    tracker,
    fields,
    events,
    upcoming,
    todo,
    running,
    span: spans ? spanStats(events) : null,
    stats,
    goal,
    achievements: achievements(tracker, stats, goal),
    display,
    digest: digestOf(events, fields, display, spans, now, tz),
  };
}

/**
 * The same view without its entries, and without the statistics that only a tracker's own
 * screen reads (every gap, every day): small enough to keep for every tracker, and to send.
 */
export function summaryOf(v: TrackerView): TrackerView {
  return { ...v, events: [], stats: { ...v.stats, gaps: [], perDay: new Map() } };
}
