import type { DisplayMode, LifeEvent, Period, Tracker, TrackerField } from '../types';
import { isSpan } from './span';

/**
 * What a tile shows big:
 * - since: time since the last one (« 6 mois et 2 jours »);
 * - count: how many times today, this week;
 * - span: length of the last period, or the running one (span trackers);
 * - next: countdown to the next planned event;
 * - measure: a measure, its last value or its total over a period;
 * - avg: an average (length of a period, a measure per entry, or times per week);
 * - goal: progress toward the goal.
 */
export type DisplayKind = 'since' | 'count' | 'span' | 'next' | 'measure' | 'avg' | 'goal';

export interface Display {
  kind: DisplayKind;
  /** measure: the field. None: the last values of all measures (the automatic choice). */
  field?: string;
  /** measure: the last value, the total over `period`, or its average over `period` (a success rate). */
  agg?: 'last' | 'sum' | 'avg';
  period?: Period;
}

const PERIODS: readonly Period[] = ['day', 'week', 'month'];
const SIMPLE: readonly DisplayKind[] = ['since', 'count', 'span', 'next', 'avg', 'goal'];

/** Reads the stored choice: null when automatic or not understood. */
export function parseDisplay(s: string | null | undefined): Display | null {
  if (!s) return null;
  if ((SIMPLE as readonly string[]).includes(s)) return { kind: s as DisplayKind };
  const m = /^measure:([\w-]{1,64}):(last|(?:sum|avg):(?:day|week|month))$/.exec(s);
  if (!m) return null;
  if (m[2] === 'last') return { kind: 'measure', field: m[1], agg: 'last' };
  const [agg, period] = m[2].split(':');
  return { kind: 'measure', field: m[1], agg: agg as 'sum' | 'avg', period: period as Period };
}

export function formatDisplay(d: Display | null): string | null {
  if (!d) return null;
  if (d.kind !== 'measure') return d.kind;
  if (!d.field) return null;
  return (d.agg === 'sum' || d.agg === 'avg') && d.period && PERIODS.includes(d.period)
    ? `measure:${d.field}:${d.agg}:${d.period}`
    : `measure:${d.field}:last`;
}

/** A stored value as it should be kept: the canonical form, or null. */
export function validDisplay(v: unknown): string | null {
  return typeof v === 'string' ? formatDisplay(parseDisplay(v)) : null;
}

type Facts = Pick<Tracker, 'span' | 'show_next' | 'display_mode' | 'goal_kind' | 'goal_count' | 'goal_period'>;

const hasGoal = (t: Facts) => !!(t.goal_kind && t.goal_count && t.goal_period);

/**
 * The choices that make sense for this tracker, in the order of the picker. `planned`:
 * something is planned (the countdown is only offered then, or when already chosen).
 */
export function displayOptions(
  t: Facts,
  fields: Pick<TrackerField, 'id'>[],
  planned: boolean,
  current: Display | null = null,
): Display[] {
  const out: Display[] = [];
  if (isSpan(t)) out.push({ kind: 'span' });
  out.push({ kind: 'since' });
  if (!isSpan(t)) out.push({ kind: 'count' });
  if (planned || t.show_next === 1 || current?.kind === 'next') out.push({ kind: 'next' });
  for (const f of fields) {
    const own = current?.kind === 'measure' && current.field === f.id ? current : null;
    out.push(own ?? { kind: 'measure', field: f.id, agg: 'last' });
  }
  out.push({ kind: 'avg' });
  if (hasGoal(t)) out.push({ kind: 'goal' });
  return out;
}

/** What a tracker lacks for a choice it is not offered: periods, a goal, a measure, a planned event. */
export type Unlock = 'span' | 'goal' | 'fields' | 'plan';

/**
 * The choices not offered to this tracker yet, with what would offer them, so that the picker
 * can show them greyed out. Only what can be added: « Number of times » for a span tracker is
 * left out, a span tracker counts periods.
 */
export function lockedOptions(
  t: Facts,
  fields: Pick<TrackerField, 'id'>[],
  planned: boolean,
): { display: Display; unlock: Unlock }[] {
  const offered = new Set(displayOptions(t, fields, planned).map((d) => d.kind));
  const out: { display: Display; unlock: Unlock }[] = [];
  if (!offered.has('span')) out.push({ display: { kind: 'span' }, unlock: 'span' });
  if (!offered.has('next')) out.push({ display: { kind: 'next' }, unlock: 'plan' });
  if (!offered.has('measure')) out.push({ display: { kind: 'measure' }, unlock: 'fields' });
  if (!offered.has('goal')) out.push({ display: { kind: 'goal' }, unlock: 'goal' });
  return out;
}

/**
 * The automatic choice. It keeps what the tile showed before this choice existed: periods
 * for a span tracker, the countdown or the time since when asked for, else the measures,
 * the goal, the countdown when only planned events exist, and the count.
 */
export function autoDisplay(t: Facts, fields: Pick<TrackerField, 'id'>[], past: number, planned: boolean): Display {
  if (isSpan(t)) return { kind: 'span' };
  if (t.show_next === 1) return { kind: 'next' };
  if (t.display_mode === 'abstinence') return { kind: 'since' };
  if (fields.length) return { kind: 'measure' };
  if (hasGoal(t)) return { kind: 'goal' };
  if (!past && planned) return { kind: 'next' };
  return { kind: 'count' };
}

/** What the tile shows: the user's choice while it still makes sense, else the automatic one. */
export function resolveDisplay(
  t: Facts & Pick<Tracker, 'display'>,
  fields: Pick<TrackerField, 'id'>[],
  past: LifeEvent[] | number,
  planned: boolean,
): Display {
  const chosen = parseDisplay(t.display);
  const n = typeof past === 'number' ? past : past.length;
  if (!chosen) return autoDisplay(t, fields, n, planned);
  if (chosen.kind === 'goal' && !hasGoal(t)) return autoDisplay(t, fields, n, planned);
  if (chosen.kind === 'measure' && !fields.some((f) => f.id === chosen.field))
    return autoDisplay(t, fields, n, planned);
  if (chosen.kind === 'span' && !isSpan(t)) return autoDisplay(t, fields, n, planned);
  if (chosen.kind === 'count' && isSpan(t)) return autoDisplay(t, fields, n, planned);
  return chosen;
}

/**
 * The older columns that follow the choice, so that apps that predate it show the same:
 * the countdown (show_next), and the two choices that were the old « show big » buttons,
 * « time since » and « number of times » (display_mode, which also picks the trophies).
 */
export function displayFlags(
  display: string | null,
  mode: DisplayMode,
): { display_mode: DisplayMode; show_next: number | null } {
  const kind = parseDisplay(display)?.kind;
  return {
    display_mode: kind === 'since' ? 'abstinence' : kind === 'count' ? 'frequency' : mode,
    show_next: kind === 'next' ? 1 : null,
  };
}
