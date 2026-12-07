/** Units that convert into each other (merging trackers whose measures use different units). */

/** Each family: unit → how many base units it makes. */
const FAMILIES: Record<string, number>[] = [
  { m: 1, km: 1000, mi: 1609.344, ft: 0.3048, yd: 0.9144 },
  { s: 1, min: 60, h: 3600 },
  { kcal: 1, cal: 0.001, kj: 1 / 4.184 },
  { g: 1, kg: 1000, lb: 453.59237, lbs: 453.59237, oz: 28.349523125 },
  { ml: 1, cl: 10, dl: 100, l: 1000 },
  { 'km/h': 1, 'm/s': 3.6, mph: 1.609344 },
];

const clean = (u: string | null | undefined) => (u ?? '').trim();
const find = (u: string) => {
  const low = u.toLowerCase();
  for (const fam of FAMILIES) {
    const k = Object.keys(fam).find((x) => x.toLowerCase() === low);
    if (k) return { fam, factor: fam[k] };
  }
  return null;
};

/**
 * What to multiply a value in `from` by to get it in `to`: 1 for the same unit (or when one of
 * them is empty, nothing to convert), null when the units cannot convert (km → kg).
 */
export function unitFactor(from: string | null | undefined, to: string | null | undefined): number | null {
  const a = clean(from);
  const b = clean(to);
  if (a === b || !a || !b) return 1;
  const fa = find(a);
  const fb = find(b);
  if (!fa || !fb) return a.toLowerCase() === b.toLowerCase() ? 1 : null;
  if (fa.fam !== fb.fam) return null;
  return fa.factor / fb.factor;
}
