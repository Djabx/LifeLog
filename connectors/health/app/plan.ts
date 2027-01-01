/**
 * What the person chooses for each type of an export: the tile it feeds and the measure each value
 * goes into. The server reads the file and writes the events (`../server`).
 */
import { nameUuid } from '@app/lib/db/ids';
import { fieldFactor } from '@app/lib/domain/units';
import type { TileField } from '@app/lib/types';
import { defaultAggregation, slotsOf, type Aggregation, type Slot } from './catalog';

/** What is remembered for a type between two imports (meta `health.rules`). */
export interface Rule {
  /** An existing tile, or null to create one. */
  tile: string | null;
  aggregation: Aggregation;
  /** Slot id → field id of the tile (null: value not kept). */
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

/** Whether a field can hold the values of a slot: not kilograms in a field in kilometres. */
export const fits = (slot: Pick<Slot, 'unit'>, field: Pick<TileField, 'unit'>) =>
  fieldFactor(slot.unit, field.unit) !== null;

/** The slots of a type, the unit of the samples (`raw`) standing in for one the catalog does not know. */
export const slotsWith = (key: string, raw: string): Slot[] => slotsOf(key).map((s) => ({ ...s, unit: s.unit ?? raw }));

/** What was remembered for a tile, without the fields whose unit does not fit any more. */
export function keepFitting(
  key: string,
  raw: string,
  chosen: Record<string, string | null>,
  fields: TileField[],
): Record<string, string | null> {
  const out = { ...chosen };
  for (const s of slotsWith(key, raw)) {
    const f = fields.find((x) => x.id === out[s.id]);
    if (f && !fits(s, f)) out[s.id] = null;
  }
  return out;
}

/** Guesses which field takes a slot: by name first, then by position, among those it fits. */
export function matchFields(key: string, fields: TileField[], raw = ''): Record<string, string | null> {
  const slots = slotsWith(key, raw);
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
    const i = free.findIndex((f) => fits(s, f) && hints[s.id].test(`${f.name} ${f.unit ?? ''}`));
    out[s.id] = i >= 0 ? free.splice(i, 1)[0].id : null;
  }
  const inOrder = slots.length === fields.length && slots.length > 1 && slots.every((s, i) => fits(s, fields[i]));
  if (inOrder && Object.values(out).some((v) => v === null)) {
    // Names did not help: take the fields in order.
    slots.forEach((s, i) => (out[s.id] = fields[i].id));
  }
  return out;
}

export function defaultRule(key: string): Rule {
  return { tile: null, aggregation: defaultAggregation(key), fields: {} };
}

/** Id of the entry made from a sample (same recipe as calendar events, other prefix). */
export async function healthEventId(tileId: string, uid: string): Promise<string> {
  return nameUuid('lifelog-health', tileId, uid);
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
