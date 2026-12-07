import { describe, expect, it } from 'vitest';
import { unitFactor } from './units';

describe('unitFactor', () => {
  it('converts within a family, either way', () => {
    expect(unitFactor('m', 'km')).toBeCloseTo(0.001);
    expect(unitFactor('km', 'm')).toBe(1000);
    expect(unitFactor('h', 'min')).toBe(60);
    expect(unitFactor('kJ', 'kcal')).toBeCloseTo(0.239, 3);
  });
  it('leaves values alone for the same or an empty unit', () => {
    expect(unitFactor('km', 'km')).toBe(1);
    expect(unitFactor(null, 'km')).toBe(1);
    expect(unitFactor('km', '')).toBe(1);
  });
  it('says no for units that do not fit', () => {
    expect(unitFactor('km', 'kg')).toBeNull();
    expect(unitFactor('pas', 'km')).toBeNull();
  });
});
