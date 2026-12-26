import {
  clockDuration,
  locale,
  fmtNumber,
  fmtRelative,
  fmtShortDate,
  fmtTime,
  humanDuration,
  sinceLabel,
  t,
  untilLabel,
} from './i18n/index.svelte';
import type { GoalStatus } from './domain/stats';
import { TALLY_MAX } from './domain/tile';
import type { Display } from './domain/display';
import { localOffset } from './db/store';
import { displayFields, digestOf, type Digest, type TileView } from './domain/view';
import { bareUnit, bareValue, isDuration } from './reading';
import type { LifeEvent, TileSize, TileField } from './types';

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
  /** Progress of a running period towards its planned end, 0 to 1. */
  bar?: number;
  /** A small goal, drawn as tally marks. */
  tally?: GoalStatus;
  /** A habit to keep up was left aside: the « at least » goal was missed and nothing was done since (« À reprendre »). */
  lapsed?: boolean;
  /** Measure curves (0 to 100 wide, 0 to 40 high). */
  spark?: { d: string; faded: boolean }[];
}

/**
 * « 4 verres », « 1 verre », « 12,5 km », « 1 h 03 » : a value with its unit, or the field's name when it
 * has none (a name in the plural, « Verres », loses its « s » for one: under 2 in French).
 */
function withUnit(n: number, f: TileField): string {
  const u = bareUnit(f);
  if (u) return `${bareValue(f, n, 1)} ${u}`;
  if (isDuration(f)) return bareValue(f, n);
  const name = f.name.toLocaleLowerCase();
  const one = locale().startsWith('fr') ? Math.abs(n) < 2 : Math.abs(n) === 1;
  return `${fmtNumber(n, 1)} ${one && /[^s]s$/.test(name) ? name.slice(0, -1) : name}`;
}

/** The entry figures of a display: the tile's own, or worked out from the entries for another choice. */
function digestFor(view: TileView, d: Display, now: number): Digest {
  return JSON.stringify(d) === JSON.stringify(view.display)
    ? view.digest
    : digestOf(view.events, view.fields, d, !!view.span, now, localOffset());
}

/** One curve per measure: a shared scale for a shared unit (blood pressure), else each its own. */
function sparkOf(events: LifeEvent[], fields: TileField[]): Figure['spark'] {
  if (events.length < 2) return undefined;
  const shared = new Set(fields.map((f) => f.unit)).size === 1;
  const all = events.flatMap((e) => fields.map((f) => e.measures![f.id]).filter((n) => n !== undefined));
  return fields.map((f, i) => {
    const pts = events.map((e, x) => [x, e.measures![f.id]] as const).filter(([, y]) => y !== undefined);
    const ys = shared ? all : pts.map(([, y]) => y);
    const lo = Math.min(...ys),
      hi = Math.max(...ys);
    const step = 100 / (events.length - 1);
    const d = pts
      .map(
        ([x, y], k) =>
          `${k ? 'L' : 'M'}${(x * step).toFixed(1)} ${(hi === lo ? 20 : 36 - ((y - lo) / (hi - lo)) * 32).toFixed(1)}`,
      )
      .join(' ');
    return { d, faded: i > 0 };
  });
}

function count(view: TileView): Figure {
  const s = view.stats;
  const streak = s.currentStreak > 1 ? ` · 🔥 ${t('dash.streak', { n: s.currentStreak })}` : '';
  return {
    big: t('dash.today', { n: s.today }),
    sub: t('dash.week', { n: s.thisWeek }) + streak,
    small: t('dash.today', { n: s.today }),
  };
}

/** The figure of a tile for a display choice, at `now`. */
export function figureOf(view: TileView, d: Display, now: number, size: TileSize = 'normal'): Figure {
  const s = view.stats;
  switch (d.kind) {
    case 'since': {
      const big = humanDuration(s.currentGapFrom, now);
      // A gap in a habit to keep up is not time held without: say when it was last done,
      // and flag it when the « at least » goal of the last finished period was missed and nothing was done since.
      const keepUp = view.tile.polarity === 'good' || view.goal?.kind === 'min';
      const lapsed = keepUp && view.goal?.kind === 'min' && view.goal.lapsed && s.count > 0;
      const since = sinceLabel(s.currentGapFrom, now, s.count === 0, keepUp);
      return { big, sub: lapsed ? `${t('since.lapsed')} · ${since}` : since, small: big, lapsed };
    }
    case 'span': {
      const f = spanFigure(view, now);
      return { big: f.big, sub: f.sub, small: f.big, live: f.live, bar: f.bar, none: f.none };
    }
    case 'next': {
      const next = view.upcoming[0];
      if (!next) {
        const lastKey = view.span ? 'span.last' : 'up.last';
        return {
          big: t('up.none'),
          sub: s.lastAt !== null ? t(lastKey, { when: fmtRelative(s.lastAt, now) }) : '',
          small: t('up.none'),
          none: true,
        };
      }
      const at = Date.parse(next.occurred_at);
      return {
        big: untilLabel(at, now, size === 'wide' ? 'full' : 'short'),
        sub: `📅 ${fmtShortDate(at, now)}${next.note ? ` · ${next.note}` : ''}`,
        small: untilLabel(at, now, 'bare'),
      };
    }
    case 'measure': {
      const fields = displayFields(d, view.fields);
      const f = fields[0];
      if (!f) return count(view);
      const dg = digestFor(view, d, now);
      if (d.agg === 'avg' && d.period) {
        const big = dg.avg === null ? '—' : withUnit(dg.avg, f);
        return { big, sub: `${f.name} · ${t(`period.avg.${d.period}`)}`, small: big, none: dg.avg === null };
      }
      if (d.agg === 'sum' && d.period) {
        const big = withUnit(dg.sum ?? 0, f);
        return { big, sub: t(`period.this.${d.period}`), small: big };
      }
      const recent = dg.recent;
      const last = recent.at(-1);
      if (!last) return d.field ? { big: '—', sub: f.name, small: '—', none: true } : count(view);
      // « 12,5 / 8 mmHg » : one value per measure, the unit only when it is shared.
      const vals = fields.filter((x) => last.measures![x.id] !== undefined);
      const units = new Set(fields.map((x) => x.unit));
      const big =
        fields.length === 1
          ? withUnit(last.measures![f.id], f)
          : vals.map((x) => bareValue(x, last.measures![x.id], 1)).join(' / ') +
            (units.size === 1 && bareUnit(f) ? ` ${bareUnit(f)}` : '');
      return { big, sub: fmtRelative(Date.parse(last.occurred_at), now), small: big, spark: sparkOf(recent, fields) };
    }
    case 'avg': {
      if (view.span) {
        if (view.span.avgMs === null) return { big: '—', sub: t('fig.avgLen'), small: '—', none: true };
        const big = clockDuration(view.span.avgMs);
        return { big, sub: t('fig.avgLen'), small: big };
      }
      const f = view.fields[0];
      if (f) {
        const sum = digestFor(view, d, now).summary;
        if (!sum || sum.average === null) return { big: '—', sub: t('fig.avg'), small: '—', none: true };
        const big = withUnit(sum.average, f);
        return { big, sub: t('fig.avgOf', { n: sum.count }), small: big };
      }
      // Times per week, since the first one (a week at least).
      const first = Math.min(digestFor(view, d, now).firstAt ?? now, now);
      const weeks = Math.max(1, (now - first) / (7 * 86_400_000));
      const big = t('fig.times', { n: fmtNumber(s.count / weeks, 1) });
      return { big, sub: t('fig.perWeek'), small: big };
    }
    case 'goal': {
      const g = view.goal;
      if (!g) return count(view);
      const fmt = (n: number) => (g.unit === 'minutes' ? clockDuration(n * 60_000) : String(n));
      const big = `${fmt(g.current)} / ${fmt(g.target)}`;
      const streak =
        s.currentStreak > 1 && g.unit === 'count' ? ` · 🔥 ${t('dash.streak', { n: s.currentStreak })}` : '';
      const tally = g.unit === 'count' && g.target > 0 && g.target <= TALLY_MAX ? g : undefined;
      return { big, sub: t(`period.this.${g.period}`) + streak, small: big, tally };
    }
    default:
      return count(view);
  }
}

/** « En cours depuis 12:00 » for today's start, « En cours depuis le 1 déc. à 12:00 » otherwise. */
export function spanSinceLabel(from: number, now: number): string {
  const time = fmtTime(from);
  if (new Date(from).toDateString() === new Date(now).toDateString()) return t('span.since', { time });
  return t('span.sinceDate', { date: fmtShortDate(from, now), time });
}

/**
 * What a period tile says about itself, in one place (tile and detail page):
 * running (with its planned end, if any), else the last finished period, plus the next planned one.
 */
export function spanFigure(
  view: TileView,
  now: number,
): { big: string; sub: string; live?: string; bar?: number; none?: boolean } {
  const sp = view.span;
  const avg = sp && sp.avgMs !== null && view.stats.count > 1 ? t('span.avg', { d: clockDuration(sp.avgMs) }) : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  const run = view.running;
  if (run) {
    const from = Date.parse(run.occurred_at);
    const end = run.ended_at ? Date.parse(run.ended_at) : null;
    if (end === null) return { big: clockDuration(now - from), live: spanSinceLabel(from, now), sub: avg };
    // A planned end is what matters: say what is left, then since when and how long it has lasted.
    const time = fmtTime(from);
    const started =
      new Date(from).toDateString() === new Date(now).toDateString()
        ? t('span.startedTime', { time })
        : t('span.startedDate', { date: fmtShortDate(from, now), time });
    return {
      big: t('span.endsIn', { when: untilLabel(end, now) }),
      live: t('span.runningEnd', { date: fmtShortDate(end, now) }),
      bar: end > from ? Math.min(1, Math.max(0, (now - from) / (end - from))) : undefined,
      sub: join(started, t('span.elapsed', { d: clockDuration(now - from) })),
    };
  }
  const next = view.upcoming[0];
  const nextText = next ? t('span.next', { when: untilLabel(Date.parse(next.occurred_at), now) }) : '';
  if (sp?.last) {
    return {
      big: clockDuration(sp.lastMs),
      sub: join(t('span.last', { when: fmtRelative(Date.parse(sp.last.ended_at!), now) }), next ? '' : avg, nextText),
    };
  }
  return { big: t('span.never'), sub: nextText, none: true };
}

/** The name of a display choice: « Depuis quand », or the measure's name. */
export function displayLabel(d: Display, view: Pick<TileView, 'fields'>): string {
  if (d.kind === 'measure') {
    const f = d.field ? view.fields.find((x) => x.id === d.field) : view.fields.length === 1 ? view.fields[0] : null;
    return f?.name ?? t('form.fold.fields');
  }
  return t(`display.${d.kind}`);
}
