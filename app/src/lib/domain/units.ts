/**
 * What the units of the measures mean (ADR 0097). A unit is stored as it was written (a UCUM code
 * from the picker, or the person's own text); what reads it goes through the table shared with the
 * server (`connectors/units.json`), never through a list of names of its own.
 */
import TABLE from '../../../../connectors/units.json';

export interface Unit {
  /** The UCUM code. */
  code: string;
  /** Other ways it is written: by hand, or by a source. */
  aliases: string[];
  /** Units of one family convert into each other. */
  family: string;
  /** How many of the family's base unit it makes. */
  factor: number;
  /** Values in it add up over a period (distances do, weights do not). */
  adds_up: boolean;
}

export const UNITS: Unit[] = TABLE.units;

type Written = string | null | undefined;
const clean = (u: Written) => (u ?? '').trim();

const exact = new Map<string, Unit>();
const anyCase = new Map<string, Unit>();
for (const unit of UNITS)
  for (const name of [unit.code, ...unit.aliases]) {
    exact.set(name, unit);
    if (!anyCase.has(name.toLowerCase())) anyCase.set(name.toLowerCase(), unit);
  }

/** The unit a text names, or null when the table does not know it. « Cal » is not « cal ». */
export function unitOf(written: Written): Unit | null {
  const u = clean(written);
  return exact.get(u) ?? anyCase.get(u.toLowerCase()) ?? null;
}

/**
 * What to multiply a value in `from` by to get it in `to`: 1 for the same unit (or when one of
 * them is empty, nothing to convert), null when the units cannot convert (km → kg).
 */
export function unitFactor(from: Written, to: Written): number | null {
  const a = clean(from);
  const b = clean(to);
  if (a === b || !a || !b) return 1;
  const ua = unitOf(a);
  const ub = unitOf(b);
  if (!ua || !ub) return a.toLowerCase() === b.toLowerCase() ? 1 : null;
  if (ua === ub) return 1;
  return ua.family === ub.family ? ua.factor / ub.factor : null;
}

/**
 * The same for a value whose field is already chosen (by the person, or by its place): a unit the
 * table does not know says nothing against it, so the value goes as it is. Null only when both are
 * known and cannot convert: the value would be wrong there.
 */
export function fieldFactor(from: Written, to: Written): number | null {
  return unitOf(from) && unitOf(to) ? unitFactor(from, to) : 1;
}
