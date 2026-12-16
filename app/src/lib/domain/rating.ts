/**
 * Star ratings: a measure whose unit is « ★ » is a whole-number rating from 0 to 5. It is
 * stored like any other measure (a number in `event.measures`), so sync, export, import and the
 * statistics (average…) need nothing new. It is never required: a show can be rated long after.
 */
import type { TileField } from '../types';

export const RATING_UNIT = '★';
export const RATING_MAX = 5;

/** Whether a measure is a star rating. */
export function isRating(f: Partial<Pick<TileField, 'unit'>>): boolean {
  return f.unit === RATING_UNIT;
}

/** The measures that must be typed for an entry to be complete (all but the ratings). */
export function requiredFields<T extends Partial<Pick<TileField, 'unit'>>>(fields: T[]): T[] {
  return fields.filter((f) => !isRating(f));
}

/** A value as a whole rating, or null when it is not one. */
export function toRating(n: unknown): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(RATING_MAX, Math.max(0, Math.round(n)));
}

/** « ★★★☆☆ » for a rating; with a fractional value (an average), rounded to the nearest star. */
export function starsText(n: number): string {
  const r = toRating(n) ?? 0;
  return RATING_UNIT.repeat(r) + '☆'.repeat(RATING_MAX - r);
}
