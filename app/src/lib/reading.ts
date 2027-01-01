import { fmtNumber, clockDuration } from './i18n/index.svelte';
import { isRating, starsText } from './domain/rating';
import { unitFactor, unitOf } from './domain/units';
import { durationOf } from './domain/span';
import { unitLabel } from './templates';
import type { LifeEvent, TileField } from './types';

/** Milliseconds in the unit of time a measure is in, or null when it is in no such unit. */
export function msOf(f: Pick<TileField, 'unit'>): number | null {
  const u = unitOf(f.unit);
  return u?.family === 'time' ? u.factor * 1000 : null;
}

/** Counted in kilometres or miles: how far an outing went (metres could be its climb). */
export const isDistance = (f: Pick<TileField, 'unit'>) => ['km', '[mi_i]'].includes(unitOf(f.unit)?.code ?? '');

/** Measured in minutes or hours: its values read as durations, unit included. */
export const isDuration = (f: Pick<TileField, 'unit'>) => (msOf(f) ?? 0) >= 60_000;

/** A measure as it reads: « 6,02 km », « 1 h 03 », « ★★★☆☆ ». */
export function valueText(f: Pick<TileField, 'unit'>, v: number): string {
  if (isRating(f)) return starsText(v);
  if (isDuration(f)) return clockDuration(v * msOf(f)!);
  return `${fmtNumber(v)}${f.unit ? ' ' + unitLabel(f.unit) : ''}`;
}

/** The measures of an entry on one line, but the one already shown elsewhere. */
export function measureText(fields: TileField[], e: LifeEvent, but: TileField | null = null): string {
  return fields
    .filter((f) => e.measures?.[f.id] !== undefined && f.id !== but?.id)
    .map((f) => (isRating(f) ? '' : `${f.name} `) + valueText(f, e.measures![f.id]))
    .join(' · ');
}

/** A value whose unit is written elsewhere (a table, an axis): « 6,02 », but « 1 h 03 » for a duration. */
export function bareValue(f: Pick<TileField, 'unit'>, v: number, digits = 2): string {
  return isDuration(f) ? valueText(f, v) : fmtNumber(v, digits);
}

/** The unit to write beside bare values: none for a duration, which carries its own. */
export const bareUnit = (f: Pick<TileField, 'unit'>) => (isDuration(f) ? '' : unitLabel(f.unit));

/** The title of bare values: « Distance (km) », « Durée ». */
export function fieldTitle(f: Pick<TileField, 'name' | 'unit'>): string {
  const unit = bareUnit(f);
  return unit ? `${f.name} (${unit})` : f.name;
}

/** Average speed in km/h, when the entry has a distance (in km or miles) and a duration. */
export function speedOf(fields: TileField[], e: LifeEvent): number | null {
  const value = (f: TileField | undefined) => (f ? e.measures?.[f.id] : undefined);
  const far = fields.find(isDistance);
  const km = value(far) === undefined ? null : value(far)! * unitFactor(far!.unit, 'km')!;
  const timed = fields.find((f) => msOf(f));
  const v = value(timed);
  const ms = v !== undefined ? v * msOf(timed!)! : durationOf(e);
  return km && ms > 0 ? km / (ms / 3_600_000) : null;
}

/** What the outings of a tile are compared on: its first number, else the length of a period. */
export function mainMeasure(fields: TileField[], span: boolean) {
  const field = fields.find((f) => !isRating(f)) ?? null;
  if (!field && !span) return null;
  return {
    field,
    of: (e: LifeEvent): number | null => (field ? (e.measures?.[field.id] ?? null) : durationOf(e)),
    text: (v: number) => (field ? valueText(field, v) : clockDuration(v)),
  };
}
