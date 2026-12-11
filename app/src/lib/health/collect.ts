/**
 * Turns what the file holds into entries, ready for a tracker: the first pass counts the types
 * (`Scanner`), the second keeps the ones the person selected (`Collector`).
 */
import { categoryLabel, isSleepAsleep, isSleepInBed, keyOfRecord, kindOfKey, normalize, workoutKey } from './catalog';
import type { Aggregation } from './catalog';
import type { HealthRecord, HealthWorkout } from '../io/health';

export interface TypeSummary {
  key: string;
  count: number;
  first: string;
  last: string;
  sources: string[];
  /** Raw unit of the samples, for quantities. */
  unit: string;
}

export class Scanner {
  private types = new Map<string, TypeSummary & { src: Set<string> }>();
  private sources = new Set<string>();
  total = 0;

  record = (r: HealthRecord) => this.add(keyOfRecord(r.type)?.key ?? null, r.start, r.source, r.unit);
  workout = (w: HealthWorkout) => this.add(workoutKey(w.activity), w.start, w.source, '');

  private add(key: string | null, at: string, source: string, unit: string) {
    if (!key) return;
    this.total++;
    if (source) this.sources.add(source);
    let t = this.types.get(key);
    if (!t) {
      t = { key, count: 0, first: at, last: at, sources: [], unit, src: new Set() };
      this.types.set(key, t);
    }
    t.count++;
    if (at < t.first) t.first = at;
    if (at > t.last) t.last = at;
    if (source) t.src.add(source);
  }

  result(): { total: number; sources: string[]; types: TypeSummary[] } {
    const types = [...this.types.values()].map(({ src, ...t }) => ({ ...t, sources: [...src].sort() }));
    types.sort((a, b) => b.count - a.count);
    return { total: this.total, sources: [...this.sources].sort(), types };
  }
}

/** One entry before it reaches a tracker. `values` are keyed by slot id. */
export interface HealthEntry {
  /** Stable text identifying the sample (the id is derived from it). */
  uid: string;
  start: string;
  end: string | null;
  tz: number;
  values: Record<string, number>;
  note: string | null;
}

export interface Filter {
  /** Inclusive local days, yyyy-mm-dd. */
  from?: string;
  to?: string;
  /** Sources kept; empty or absent = all. */
  sources?: string[];
}

export interface Collected {
  entries: HealthEntry[];
  /** Samples left out (double recorded sleep, incomplete blood pressure…). */
  ignored: number;
}

const GAP_MS = 90 * 60_000;
const num = (s: string | null) => {
  const n = Number(s);
  return s !== null && s !== '' && Number.isFinite(n) ? n : null;
};

export class Collector {
  private records = new Map<string, HealthRecord[]>();
  private workouts = new Map<string, HealthWorkout[]>();

  constructor(
    private keys: Set<string>,
    private filter: Filter = {},
  ) {}

  private kept(day: string, source: string): boolean {
    const f = this.filter;
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    return !f.sources?.length || f.sources.includes(source);
  }

  record = (r: HealthRecord) => {
    const k = keyOfRecord(r.type);
    if (!k || !this.keys.has(k.key) || !this.kept(r.day, r.source)) return;
    const list = this.records.get(k.key) ?? [];
    list.push(r);
    this.records.set(k.key, list);
  };

  workout = (w: HealthWorkout) => {
    const key = workoutKey(w.activity);
    if (!this.keys.has(key) || !this.kept(w.day, w.source)) return;
    const list = this.workouts.get(key) ?? [];
    list.push(w);
    this.workouts.set(key, list);
  };

  entries(key: string, aggregation: Aggregation): Collected {
    switch (kindOfKey(key)) {
      case 'workout':
        return this.workoutEntries(key);
      case 'sleep':
        return sleepNights(this.records.get(key) ?? []);
      case 'bp':
        return this.pressure(key);
      case 'category':
        return this.categories(key);
      default:
        return this.quantities(key, aggregation);
    }
  }

  private workoutEntries(key: string): Collected {
    const entries = (this.workouts.get(key) ?? []).map<HealthEntry>((w) => {
      const values: Record<string, number> = {};
      if (w.distanceKm !== null) values.distance = round(w.distanceKm);
      if (w.durationMin !== null) values.duration = round(w.durationMin);
      if (w.energyKcal !== null) values.energy = Math.round(w.energyKcal);
      return {
        uid: `workout|${w.activity}|${w.start}|${w.end}|${w.source}`,
        start: w.start,
        end: w.end,
        tz: w.tz,
        values,
        note: null,
      };
    });
    return { entries, ignored: 0 };
  }

  /** Systolic and diastolic are two samples taken together: one entry with both. */
  private pressure(key: string): Collected {
    const by = new Map<string, { start: string; tz: number; sys?: number; dia?: number; source: string }>();
    for (const r of this.records.get(key) ?? []) {
      const v = num(r.value);
      if (v === null) continue;
      const id = `${r.start}|${r.source}`;
      const e = by.get(id) ?? { start: r.start, tz: r.tz, source: r.source };
      if (r.type.endsWith('Systolic')) e.sys = v;
      else e.dia = v;
      by.set(id, e);
    }
    const entries: HealthEntry[] = [];
    let ignored = 0;
    for (const e of by.values()) {
      if (e.sys === undefined || e.dia === undefined) ignored++;
      else
        entries.push({
          uid: `bp|${e.start}|${e.source}`,
          start: e.start,
          end: null,
          tz: e.tz,
          values: { systolic: e.sys, diastolic: e.dia },
          note: null,
        });
    }
    return { entries, ignored };
  }

  private categories(key: string): Collected {
    const entries = (this.records.get(key) ?? []).map<HealthEntry>((r) => ({
      uid: `cat|${r.type}|${r.start}|${r.end}|${r.source}`,
      start: r.start,
      end: r.end !== r.start ? r.end : null,
      tz: r.tz,
      values: {},
      note: categoryLabel(r.value),
    }));
    return { entries, ignored: 0 };
  }

  private quantities(key: string, aggregation: Aggregation): Collected {
    const list = (this.records.get(key) ?? []).filter((r) => num(r.value) !== null);
    if (aggregation === 'each') {
      return {
        entries: list.map((r) => {
          const n = normalize(num(r.value)!, r.unit);
          return {
            uid: `q|${r.type}|${r.start}|${r.end}|${r.source}`,
            start: r.start,
            end: null,
            tz: r.tz,
            values: { value: round(n.value) },
            note: null,
          };
        }),
        ignored: 0,
      };
    }
    // One entry a day. Two devices count the same steps: for a sum only the source that saw
    // the most that day is kept; an average takes every sample.
    const days = new Map<string, Map<string, { sum: number; n: number; at: HealthRecord }>>();
    for (const r of list) {
      const n = normalize(num(r.value)!, r.unit).value;
      const bySource = days.get(r.day) ?? new Map();
      const cur = bySource.get(r.source) ?? { sum: 0, n: 0, at: r };
      cur.sum += n;
      cur.n++;
      bySource.set(r.source, cur);
      days.set(r.day, bySource);
    }
    const entries: HealthEntry[] = [];
    let ignored = 0;
    for (const [day, bySource] of days) {
      const all = [...bySource.values()];
      let value: number;
      if (aggregation === 'day-sum') {
        const best = all.reduce((a, b) => (b.sum > a.sum ? b : a));
        value = best.sum;
        ignored += all.reduce((s, x) => s + x.n, 0) - best.n;
      } else {
        value = all.reduce((s, x) => s + x.sum, 0) / all.reduce((s, x) => s + x.n, 0);
      }
      const tz = all[0].at.tz;
      entries.push({
        uid: `day|${key}|${day}`,
        start: noon(day, tz),
        end: null,
        tz,
        values: { value: round(value) },
        note: null,
      });
    }
    return { entries, ignored };
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Noon of a local day, as an instant. */
function noon(day: string, tz: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) - tz * 60_000).toISOString();
}

/**
 * Sleep phases become one period per night: asleep phases (or "in bed" for old exports)
 * closer than 90 minutes are joined. A night seen by several devices is kept once, from the
 * Watch if there is one, else from the source that recorded the most.
 */
export function sleepNights(records: HealthRecord[]): Collected {
  interface Night {
    start: number;
    end: number;
    tz: number;
    source: string;
    asleepMs: number;
  }
  const bySource = new Map<string, HealthRecord[]>();
  for (const r of records) bySource.set(r.source, [...(bySource.get(r.source) ?? []), r]);
  const nights: Night[] = [];
  for (const [source, list] of bySource) {
    const asleep = list.filter((r) => isSleepAsleep(r.value));
    const used = asleep.length ? asleep : list.filter((r) => isSleepInBed(r.value));
    const segs = used
      .map((r) => ({ s: Date.parse(r.start), e: Date.parse(r.end), tz: r.tz }))
      .sort((a, b) => a.s - b.s);
    let cur: Night | null = null;
    for (const g of segs) {
      if (cur && g.s - cur.end <= GAP_MS) {
        cur.end = Math.max(cur.end, g.e);
        cur.asleepMs += g.e - g.s;
      } else {
        if (cur) nights.push(cur);
        cur = { start: g.s, end: g.e, tz: g.tz, source, asleepMs: g.e - g.s };
      }
    }
    if (cur) nights.push(cur);
  }
  const rank = (n: Night) => (/watch/i.test(n.source) ? 1e15 : 0) + n.asleepMs;
  nights.sort((a, b) => rank(b) - rank(a));
  const kept: Night[] = [];
  let ignored = 0;
  for (const n of nights) {
    if (kept.some((k) => n.start < k.end && n.end > k.start)) ignored++;
    else kept.push(n);
  }
  kept.sort((a, b) => a.start - b.start);
  return {
    entries: kept.map((n) => ({
      uid: `sleep|${new Date(n.start).toISOString()}|${new Date(n.end).toISOString()}|${n.source}`,
      start: new Date(n.start).toISOString(),
      end: new Date(n.end).toISOString(),
      tz: n.tz,
      values: {},
      note: null,
    })),
    ignored,
  };
}
