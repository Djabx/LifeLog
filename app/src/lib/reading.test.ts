import { describe, expect, it } from 'vitest';
import type { LifeEvent, TileField } from './types';
import { bareValue, fieldTitle, isDistance, speedOf, valueText } from './reading';

const f = (unit: string | null) => ({ name: 'Measure', unit });

describe('bareValue and fieldTitle', () => {
  it('leave the unit to the title, except for a duration, which carries its own', () => {
    expect([fieldTitle(f('km')), bareValue(f('km'), 6.024), bareValue(f('km'), 6.024, 1)]).toEqual([
      'Measure (km)',
      '6.02',
      '6',
    ]);
    expect([fieldTitle(f(null)), bareValue(f(null), 3)]).toEqual(['Measure', '3']);
    for (const [unit, v] of [
      ['min', 63],
      ['h', 1.05],
    ] as const) {
      expect(fieldTitle(f(unit))).toBe('Measure');
      expect(bareValue(f(unit), v)).toBe('1 h 03');
      expect(bareValue(f(unit), v)).toBe(valueText(f(unit), v));
    }
  });
});

describe('units written another way', () => {
  it('read as a duration or a distance all the same', () => {
    expect(valueText(f('hr'), 1.05)).toBe(valueText(f('h'), 1.05));
    expect(valueText(f('mn'), 63)).toBe(valueText(f('min'), 63));
    expect([isDistance(f('[mi_i]')), isDistance(f('KM')), isDistance(f('m')), isDistance(f(null))]).toEqual([
      ...[true, true, false, false],
    ]);
    const fields = [
      { id: 'd', unit: 'mi' },
      { id: 't', unit: 'hr' },
    ] as TileField[];
    const ride = { measures: { d: 10, t: 0.5 } } as unknown as LifeEvent;
    expect(speedOf(fields, ride)).toBeCloseTo(32.19, 2);
    expect(speedOf(fields, { measures: { t: 1 } } as unknown as LifeEvent)).toBeNull();
  });
});
