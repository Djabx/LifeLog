import { describe, expect, it } from 'vitest';
import { bareValue, fieldTitle, valueText } from './reading';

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
