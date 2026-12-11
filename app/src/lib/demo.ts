import { t } from './i18n/index.svelte';
import { TEMPLATES } from './templates';
import type { FieldInput, TrackerInput } from './types';

/**
 * Demo data: a few trackers from the templates, with months of history, so that someone can
 * try LifeLog (or take screenshots) without typing anything. Generated relative to `now`
 * with a fixed seed: always fresh, and the same every time.
 */
export interface DemoEvent {
  occurred_at: string;
  ended_at?: string | null;
  /** Measures by field position (field ids only exist once the tracker is saved). */
  values?: number[];
  note?: string | null;
}

export interface DemoTracker {
  tracker: TrackerInput;
  fields: FieldInput[];
  events: DemoEvent[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Small seeded random generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Local midnight `days` days before `now`, plus `minutes` into that day. */
function at(now: number, days: number, minutes: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.getTime() + Math.round(minutes) * MIN;
}

const iso = (ms: number) => new Date(ms).toISOString();
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

function fromTemplate(id: string, over: Partial<TrackerInput> = {}): Pick<DemoTracker, 'tracker' | 'fields'> {
  const tpl = TEMPLATES.find((x) => x.id === id)!;
  return {
    tracker: {
      // « Course (démo) »: told apart from the user's own trackers at a glance.
      name: t('demo.name', { name: t(tpl.name) }),
      // One group for all of them, so the demo is easy to find (and to select and trash at once).
      grp: t('demo.group'),
      icon: tpl.icon,
      color: tpl.color,
      polarity: tpl.polarity,
      display_mode: tpl.display_mode,
      goal_kind: tpl.goal?.kind ?? null,
      goal_count: tpl.goal?.count ?? null,
      goal_period: tpl.goal?.period ?? null,
      show_next: tpl.show_next ? 1 : null,
      span: tpl.span ? 1 : null,
      ...over,
    },
    fields: (tpl.fields ?? []).map((f) => ({ name: t(f.name), unit: f.unit })),
  };
}

export function demoData(now = Date.now(), seed = 42): DemoTracker[] {
  const rnd = random(seed);
  const pick = (lo: number, hi: number) => lo + rnd() * (hi - lo);
  /** Only past events, except the ones meant to be planned. */
  const past = (list: DemoEvent[]) =>
    list.filter((e) => Date.parse(e.occurred_at) <= now && (!e.ended_at || Date.parse(e.ended_at) <= now));
  const out: DemoTracker[] = [];

  // Meditation: most mornings for two months, last done 3 days ago.
  const meditation: DemoEvent[] = [];
  for (let d = 60; d >= 3; d--) {
    if (d === 3 || rnd() < 0.85)
      meditation.push({ occurred_at: iso(at(now, d, pick(6.5 * 60, 8 * 60))), values: [Math.round(pick(8, 25))] });
  }
  out.push({
    ...fromTemplate('meditation', { display: 'since', display_mode: 'abstinence' }),
    events: past(meditation),
  });

  // Cigarettes: about 8 a day, quit 70 days ago, one slip 25 days ago.
  const cigarettes: DemoEvent[] = [];
  for (let d = 180; d >= 70; d--) {
    const n = Math.round(pick(5, 11));
    for (let i = 0; i < n; i++) cigarettes.push({ occurred_at: iso(at(now, d, pick(8 * 60, 23 * 60))) });
  }
  cigarettes.push({ occurred_at: iso(at(now, 25, 22 * 60 + 40)), note: t('demo.slip') });
  out.push({ ...fromTemplate('cigarette'), events: past(cigarettes) });

  // Runs: about 3 a week for 6 months, a little faster over time.
  const runs: DemoEvent[] = [];
  for (let d = 180; d >= 1; d--) {
    if (rnd() < 0.42) {
      const km = round(pick(5, 12));
      const pace = pick(5.2, 6.4) - (180 - d) / 400;
      runs.push({ occurred_at: iso(at(now, d, pick(7 * 60, 19 * 60))), values: [km, Math.round(km * pace)] });
    }
  }
  out.push({ ...fromTemplate('run'), events: past(runs) });

  // Sleep: every night for two months.
  const sleep: DemoEvent[] = [];
  for (let d = 60; d >= 1; d--) {
    const start = at(now, d, pick(22.5 * 60, 24.75 * 60));
    sleep.push({ occurred_at: iso(start), ended_at: iso(start + pick(5.75, 8.5) * HOUR) });
  }
  out.push({ ...fromTemplate('sleep'), events: past(sleep) });

  // Coffee: 1 to 4 a day, today included.
  const coffee: DemoEvent[] = [];
  for (let d = 60; d >= 0; d--) {
    const n = Math.round(pick(1, 4));
    for (let i = 0; i < n; i++) coffee.push({ occurred_at: iso(at(now, d, pick(7 * 60, 17 * 60))) });
  }
  out.push({ ...fromTemplate('coffee'), events: past(coffee) });

  // Concerts: a few over the year, and one planned.
  const concerts: DemoEvent[] = [320, 250, 190, 110, 45].map((d) => ({ occurred_at: iso(at(now, d, 20.5 * 60)) }));
  concerts.push({ occurred_at: iso(at(now, -18, 20 * 60)), note: t('demo.concert') });
  out.push({ ...fromTemplate('concert'), events: concerts });

  // Weight: weekly, slowly going down.
  const weight: DemoEvent[] = [];
  for (let w = 26; w >= 0; w--)
    weight.push({ occurred_at: iso(at(now, w * 7 + 1, 7.5 * 60)), values: [round(78 + w * 0.15 + pick(-0.6, 0.6))] });
  out.push({ ...fromTemplate('weight'), events: past(weight) });

  return out;
}
