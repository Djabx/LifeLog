/**
 * From the types the person selected to rows in trackers: which tracker each type feeds, which
 * measure each value goes into, and the stable id of every entry.
 */
import type { FieldInput, TrackerField, TrackerInput } from '../types';
import { defaultAggregation, iconOf, kindOfKey, slotsOf, type Aggregation } from './catalog';
import type { HealthEntry } from './collect';

/** What is remembered for a type between two imports (meta `health.rules`). */
export interface Rule {
  /** An existing tracker, or null to create one. */
  tracker: string | null;
  aggregation: Aggregation;
  /** Slot id → field id of the tracker (null: value not kept). */
  fields: Record<string, string | null>;
}

export type Rules = Record<string, Rule>;

export const META_KEY = 'health.rules';

export function readRules(raw: string | null): Rules {
  if (!raw) return {};
  try {
    const r = JSON.parse(raw);
    return r && typeof r === 'object' ? (r as Rules) : {};
  } catch {
    return {};
  }
}

/** Guesses which field takes a slot: by name first, then by position. */
export function matchFields(key: string, fields: TrackerField[]): Record<string, string | null> {
  const slots = slotsOf(key);
  const hints: Record<string, RegExp> = {
    distance: /dist|km/i,
    duration: /dur|time|temps|min/i,
    energy: /energ|kcal|cal/i,
    systolic: /sys/i,
    diastolic: /dia/i,
    value: /./,
  };
  const out: Record<string, string | null> = {};
  const free = [...fields];
  for (const s of slots) {
    const i = free.findIndex((f) => hints[s.id].test(`${f.name} ${f.unit ?? ''}`));
    out[s.id] = i >= 0 ? free.splice(i, 1)[0].id : null;
  }
  if (slots.length === fields.length && slots.length > 1 && Object.values(out).some((v) => v === null)) {
    // Names did not help: take the fields in order.
    slots.forEach((s, i) => (out[s.id] = fields[i].id));
  }
  return out;
}

/** The tracker to create for a type, with its measures. */
export function newTracker(key: string, name: string, slotName: (id: string, fallback: string) => string = (_, f) => f, group: string | null = null): { tracker: TrackerInput; fields: FieldInput[] } {
  const span = kindOfKey(key) === 'sleep';
  const tracker: TrackerInput = {
    name,
    icon: iconOf(key),
    color: null,
    polarity: 'neutral',
    display_mode: 'frequency',
    goal_kind: null,
    goal_count: null,
    goal_period: null,
    achievements: null,
    tile: null,
    show_next: null,
    span: span ? 1 : null,
    display: null,
    manual: 0,
    grp: group,
  };
  return { tracker, fields: slotsOf(key).map((s) => ({ name: slotName(s.id, s.name), unit: s.unit })) };
}

export function defaultRule(key: string): Rule {
  return { tracker: null, aggregation: defaultAggregation(key), fields: {} };
}

/** Id of the entry made from a sample (same recipe as calendar events, other prefix). */
export async function healthEventId(trackerId: string, uid: string): Promise<string> {
  const data = new TextEncoder().encode(`lifelog-health\n${trackerId}\n${uid}`);
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An entry ready for the store. */
export interface HealthItem {
  id: string;
  /** Key of the Health type, kept in `event.source`. */
  key: string;
  uid: string;
  start: string;
  end: string | null;
  tz_offset: number;
  measures: Record<string, number> | null;
  note: string | null;
  /** Fingerprint of the values: a changed one means the file corrects the entry. */
  hash: string;
}

export async function healthItems(trackerId: string, key: string, entries: HealthEntry[], fields: Record<string, string | null>, span: boolean): Promise<HealthItem[]> {
  return Promise.all(
    entries.map(async (e) => {
      const measures: Record<string, number> = {};
      for (const [slot, v] of Object.entries(e.values)) {
        const f = fields[slot];
        if (f) measures[f] = v;
      }
      return {
        id: await healthEventId(trackerId, e.uid),
        key,
        uid: e.uid,
        start: e.start,
        end: span ? e.end : null,
        tz_offset: e.tz,
        measures: Object.keys(measures).length ? measures : null,
        note: e.note,
        hash: `${span ? e.end : ''}|${JSON.stringify(measures)}`,
      };
    }),
  );
}

export interface HealthSource {
  health: string;
  uid: string;
  h: string;
}

export function readHealthSource(raw: string | null | undefined): HealthSource | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && typeof s === 'object' && typeof s.health === 'string' ? (s as HealthSource) : null;
  } catch {
    return null;
  }
}

export interface HealthImportSummary {
  added: number;
  /** Existing entries the file corrects. */
  updated: number;
  /** Already there, same values. */
  unchanged: number;
  /** In the trash, or erased for good: not brought back. */
  skipped: number;
}

/** Items sent to the store per call, so a big export shows progress and never freezes the screen. */
export const IMPORT_BATCH = 2000;

/**
 * Runs `importHealth` over `items` in batches and adds up the summaries. `onBatch` gets the
 * ratio done, and the screen gets to draw between batches.
 */
export async function importInBatches(
  items: HealthItem[],
  send: (batch: HealthItem[]) => Promise<HealthImportSummary>,
  onBatch?: (ratio: number) => void,
  size = IMPORT_BATCH,
): Promise<HealthImportSummary> {
  const sum: HealthImportSummary = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
  for (let i = 0; i < items.length || i === 0; i += size) {
    const s = await send(items.slice(i, i + size));
    for (const k of Object.keys(sum) as (keyof HealthImportSummary)[]) sum[k] += s[k];
    onBatch?.(Math.min(1, (i + size) / Math.max(items.length, 1)));
    await new Promise((r) => setTimeout(r, 0));
    if (items.length === 0) break;
  }
  return sum;
}
