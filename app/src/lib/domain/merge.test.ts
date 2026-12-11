import { describe, expect, it } from 'vitest';
import { suggestMapping } from './merge';
import type { TrackerField } from '../types';

const f = (id: string, name: string, unit: string | null): TrackerField =>
  ({ id, tracker_id: 't', name, unit, sort_order: 0 }) as unknown as TrackerField;

describe('suggestMapping', () => {
  it('matches by name and unit, ignoring case and accents', () => {
    const m = suggestMapping(
      [f('a', 'Énergie', 'kcal'), f('b', 'distance', 'km')],
      [f('x', 'Distance', 'km'), f('y', 'Energie', 'kcal')],
    );
    expect(m).toEqual({ a: 'y', b: 'x' });
  });
  it('falls back to a unique unit, then to a new measure', () => {
    const m = suggestMapping([f('a', 'Parcours', 'km'), f('b', 'Poids', 'kg')], [f('x', 'Distance', 'km')]);
    expect(m).toEqual({ a: 'x', b: 'new' });
  });
  it('uses each target measure once', () => {
    const m = suggestMapping([f('a', 'Distance', 'km'), f('b', 'Distance', 'km')], [f('x', 'Distance', 'km')]);
    expect(Object.values(m).sort()).toEqual(['new', 'x']);
  });
});

describe('suggestMapping with convertible units', () => {
  it('maps metres onto kilometres when nothing else fits', () => {
    expect(suggestMapping([f('a', 'Parcours', 'm')], [f('x', 'Distance', 'km')])).toEqual({ a: 'x' });
  });
});
