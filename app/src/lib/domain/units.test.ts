import { describe, expect, it } from 'vitest';
import { ALL_UNITS } from '../catalog';
import { MANIFESTS } from '../connectors/manifest';
import { TEMPLATES } from '../templates';
import { fieldFactor, unitFactor, unitOf, UNITS } from './units';

describe('unit table', () => {
  it('names each unit once', () => {
    const names = UNITS.flatMap((u) => [u.code, ...u.aliases]);
    expect(new Set(names).size).toBe(names.length);
    for (const u of UNITS) expect(u.factor, u.code).toBeGreaterThan(0);
  });

  it('holds, as codes, every unit of the picker, the templates and the connectors', () => {
    const streams = Object.values(MANIFESTS).flatMap((m) => m.streams ?? []);
    const used = [
      ...ALL_UNITS.map((u) => u.code),
      ...TEMPLATES.flatMap((x) => (x.fields ?? []).map((f) => f.unit)),
      ...streams.flatMap((s) => (s.fields ?? []).map((f) => f.unit)),
    ].filter((u): u is string => !!u);
    const codes = new Set(UNITS.map((u) => u.code));
    expect(used.filter((u) => !codes.has(u))).toEqual([]);
  });

  it('knows a unit by its code or another name', () => {
    expect(unitOf('mi')).toBe(unitOf('[mi_i]'));
    expect(unitOf(' BPM ')?.code).toBe('/min');
    expect(unitOf('Cal')?.code).toBe('kcal');
    expect(unitOf('cal')?.code).toBe('cal');
    for (const u of ['', null, 'toString', 'parsec']) expect(unitOf(u)).toBeNull();
  });
});

describe('unitFactor', () => {
  it('converts within a family', () => {
    expect(unitFactor('m', 'km')).toBeCloseTo(0.001);
    expect(unitFactor('km', 'm')).toBe(1000);
    expect(unitFactor('h', 'min')).toBe(60);
    expect(unitFactor('kJ', 'kcal')).toBeCloseTo(0.239, 3);
  });
  it('converts the codes of the picker', () => {
    expect(unitFactor('[mi_i]', 'km')).toBeCloseTo(1.609344);
    expect(unitFactor('[lb_av]', 'kg')).toBeCloseTo(0.45359237);
    expect(unitFactor('{steps}', 'pas')).toBe(1);
    expect(unitFactor('/min', 'bpm')).toBe(1);
  });
  it('keeps the value for the same unit, or when one is missing', () => {
    expect(unitFactor('km', 'km')).toBe(1);
    expect(unitFactor(null, 'km')).toBe(1);
    expect(unitFactor('km', '')).toBe(1);
    expect(unitFactor('Parsec', 'parsec')).toBe(1);
  });
  it('refuses units that do not convert', () => {
    expect(unitFactor('km', 'kg')).toBeNull();
    expect(unitFactor('pas', 'km')).toBeNull();
    expect(unitFactor('parsec', 'km')).toBeNull();
  });
});

describe('fieldFactor', () => {
  it('converts, leaves out what would be wrong, and keeps the value beside an unknown unit', () => {
    expect(fieldFactor('min', 'h')).toBeCloseTo(1 / 60);
    expect(fieldFactor('kg', 'km')).toBeNull();
    expect(fieldFactor('%', 'points')).toBe(1);
    expect(fieldFactor(null, 'km')).toBe(1);
  });
});
