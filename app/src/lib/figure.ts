import { clockDuration, locale, fmtNumber, fmtRelative, fmtShortDate, fmtTime, humanDuration, sinceLabel, t, untilLabel } from './i18n/index.svelte';
import { evDay, fieldSummaries, type GoalStatus } from './domain/stats';
import { dayKey, periodKey } from './domain/time';
import { TALLY_MAX } from './domain/tile';
import type { Display } from './domain/display';
import { localOffset } from './db/store';
import type { TrackerView } from './state.svelte';
import { unitLabel } from './templates';
import type { LifeEvent, TileSize, TrackerField } from './types';

/** What a tile (or a preview of it) shows: one big figure and a line under it. */
export interface Figure {
  big: string;
  sub: string;
  /** The text of a small tile, which has room for one short line only. */
  small: string;
  /** The big text says there is nothing to show yet (« Rien de prévu »). */
  none?: boolean;
  /** A period is running: the line above the figure (« En cours depuis 09:05 »). */
  live?: string;
  /** A small goal, drawn as tally marks. */
  tally?: GoalStatus;
  /** A habit to keep up was left aside: the « at least » goal was missed (« À reprendre »). */
  lapsed?: boolean;
  /** Measure curves (0 to 100 wide, 0 to 40 high). */
  spark?: { d: string; faded: boolean }[];
}

const RECENT = 12;

/**
 * « 4 verres », « 1 verre », « 12,5 km » : a value with its unit, or the field's name when it
 * has none (a name in the plural, « Verres », loses its « s » for one: under 2 in French).
 */
function withUnit(n: number, f: TrackerField): string {
  const u = unitLabel(f.unit);
  if (u) return `${fmtNumber(n, 1)} ${u}`;
  const name = f.name.toLocaleLowerCase();
  const one = locale().startsWith('fr') ? Math.abs(n) < 2 : Math.abs(n) === 1;
  return `${fmtNumber(n, 1)} ${one && /[^s]s$/.test(name) ? name.slice(0, -1) : name}`;
}

function measured(view: TrackerView, fields: TrackerField[]): LifeEvent[] {
  return view.events
    .filter((e) => e.measures && fields.some((f) => e.measures![f.id] !== undefined))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    .slice(-RECENT);
}

/** One curve per measure: a shared scale for a shared unit (blood pressure), else each its own. */
function sparkOf(events: LifeEvent[], fields: TrackerField[]): Figure['spark'] {
  if (events.length < 2) return undefined;
  const shared = new Set(fields.map((f) => f.unit)).size === 1;
  const all = events.flatMap((e) => fields.map((f) => e.measures![f.id]).filter((n) => n !== undefined));
  return fields.map((f, i) => {
    const pts = events.map((e, x) => [x, e.measures![f.id]] as const).filter(([, y]) => y !== undefined);
    const ys = shared ? all : pts.map(([, y]) => y);
    const lo = Math.min(...ys), hi = Math.max(...ys);
    const step = 100 / (events.length - 1);
    const d = pts.map(([x, y], k) => `${k ? 'L' : 'M'}${(x * step).toFixed(1)} ${(hi === lo ? 20 : 36 - ((y - lo) / (hi - lo)) * 32).toFixed(1)}`).join(' ');
    return { d, faded: i > 0 };
  });
}

function count(view: TrackerView): Figure {
  const s = view.stats;
  const streak = s.currentStreak > 1 ? ` · 🔥 ${t('dash.streak', { n: s.currentStreak })}` : '';
  return { big: t('dash.today', { n: s.today }), sub: t('dash.week', { n: s.thisWeek }) + streak, small: t('dash.today', { n: s.today }) };
}

/** The figure of a tracker for a display choice, at `now`. */
export function figureOf(view: TrackerView, d: Display, now: number, size: TileSize = 'normal'): Figure {
  const s = view.stats;
  switch (d.kind) {
    case 'since': {
      const big = humanDuration(s.currentGapFrom, now);
      // A gap in a habit to keep up is not time held without: say when it was last done,
      // and flag it once the « at least » goal of the last finished period was missed.
      const keepUp = view.tracker.polarity === 'good' || view.goal?.kind === 'min';
      const lapsed = keepUp && view.goal?.kind === 'min' && view.goal.lapsed && s.count > 0;
      const since = sinceLabel(s.currentGapFrom, now, s.count === 0, keepUp);
      return { big, sub: lapsed ? `${t('since.lapsed')} · ${since}` : since, small: big, lapsed };
    }
    case 'span': {
      const sp = view.span;
      if (view.running) {
        const from = Date.parse(view.running.occurred_at);
        const big = clockDuration(now - from);
        return { big, sub: '', small: big, live: t('span.since', { time: fmtTime(from) }) };
      }
      if (sp?.last) {
        const big = clockDuration(sp.lastMs);
        const avg = sp.avgMs !== null && s.count > 1 ? ` · ${t('span.avg', { d: clockDuration(sp.avgMs) })}` : '';
        return { big, sub: t('span.last', { when: fmtRelative(Date.parse(sp.last.ended_at!), now) }) + avg, small: big };
      }
      return { big: t('span.never'), sub: '', small: t('span.never'), none: true };
    }
    case 'next': {
      const next = view.upcoming[0];
      if (!next) {
        return { big: t('up.none'), sub: s.lastAt !== null ? t('up.last', { when: fmtRelative(s.lastAt, now) }) : '', small: t('up.none'), none: true };
      }
      const at = Date.parse(next.occurred_at);
      return {
        big: untilLabel(at, now, size === 'wide' ? 'full' : 'short'),
        sub: `📅 ${fmtShortDate(at, now)}${next.note ? ` · ${next.note}` : ''}`,
        small: untilLabel(at, now, 'bare'),
      };
    }
    case 'measure': {
      const fields = d.field ? view.fields.filter((f) => f.id === d.field) : view.fields;
      const f = fields[0];
      if (!f) return count(view);
      if (d.agg === 'sum' && d.period) {
        const key = periodKey(dayKey(now, localOffset()), d.period);
        const total = view.events.filter((e) => periodKey(evDay(e), d.period!) === key).reduce((n, e) => n + (e.measures?.[f.id] ?? 0), 0);
        const big = withUnit(total, f);
        return { big, sub: t(`period.this.${d.period}`), small: big };
      }
      const recent = measured(view, fields);
      const last = recent.at(-1);
      if (!last) return d.field ? { big: '—', sub: f.name, small: '—', none: true } : count(view);
      // « 12,5 / 8 mmHg » : one value per measure, the unit only when it is shared.
      const vals = fields.map((x) => last.measures![x.id]).filter((n) => n !== undefined);
      const units = new Set(fields.map((x) => x.unit));
      const big =
        fields.length === 1
          ? withUnit(vals[0], f)
          : vals.map((n) => fmtNumber(n, 1)).join(' / ') + (units.size === 1 && f.unit ? ` ${unitLabel(f.unit)}` : '');
      return { big, sub: fmtRelative(Date.parse(last.occurred_at), now), small: big, spark: sparkOf(recent, fields) };
    }
    case 'avg': {
      if (view.span) {
        if (view.span.avgMs === null) return { big: '—', sub: t('fig.avg'), small: '—', none: true };
        const big = clockDuration(view.span.avgMs);
        return { big, sub: t('fig.avg'), small: big };
      }
      const f = view.fields[0];
      if (f) {
        const sum = fieldSummaries([f], view.events)[0];
        if (sum.average === null) return { big: '—', sub: t('fig.avg'), small: '—', none: true };
        const big = withUnit(sum.average, f);
        return { big, sub: t('fig.avgOf', { n: sum.count }), small: big };
      }
      // Times per week, since the first one (a week at least).
      const first = view.events.reduce((m, e) => Math.min(m, Date.parse(e.occurred_at)), now);
      const weeks = Math.max(1, (now - first) / (7 * 86_400_000));
      const big = t('fig.times', { n: fmtNumber(s.count / weeks, 1) });
      return { big, sub: t('fig.perWeek'), small: big };
    }
    case 'goal': {
      const g = view.goal;
      if (!g) return count(view);
      const fmt = (n: number) => (g.unit === 'minutes' ? clockDuration(n * 60_000) : String(n));
      const big = `${fmt(g.current)} / ${fmt(g.target)}`;
      const streak = s.currentStreak > 1 && g.unit === 'count' ? ` · 🔥 ${t('dash.streak', { n: s.currentStreak })}` : '';
      const tally = g.unit === 'count' && g.target > 0 && g.target <= TALLY_MAX ? g : undefined;
      return { big, sub: t(`period.this.${g.period}`) + streak, small: big, tally };
    }
    default:
      return count(view);
  }
}

/** The name of a display choice: « Depuis quand », or the measure's name. */
export function displayLabel(d: Display, view: Pick<TrackerView, 'fields'>): string {
  if (d.kind === 'measure') {
    const f = d.field ? view.fields.find((x) => x.id === d.field) : view.fields.length === 1 ? view.fields[0] : null;
    return f?.name ?? t('form.fold.fields');
  }
  return t(`display.${d.kind}`);
}
