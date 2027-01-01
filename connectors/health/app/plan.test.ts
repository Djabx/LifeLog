import { describe, expect, it } from 'vitest';
import { defaultRule, healthEventId, keepFitting, matchFields, readHealthSource, readRules } from './plan';
import type { TileField } from '@app/lib/types';

const field = (id: string, name: string, unit: string | null = null): TileField => ({
  id,
  tile_id: 't',
  name,
  unit,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  deleted_at: null,
  device_id: '',
});

describe('matchFields', () => {
  it('finds a field by its name or unit', () => {
    expect(matchFields('workout:x', [field('a', 'Durée', 'min'), field('b', 'Distance', 'km')])).toEqual({
      distance: 'b',
      duration: 'a',
      energy: null,
    });
    expect(matchFields('bp', [field('a', 'Diastolic'), field('b', 'Systolic')])).toEqual({
      systolic: 'b',
      diastolic: 'a',
    });
  });
  it('falls back on the order of the fields', () => {
    expect(matchFields('bp', [field('a', 'Haut'), field('b', 'Bas')])).toEqual({ systolic: 'a', diastolic: 'b' });
  });
  it('takes the first field for a single value, none if there is none', () => {
    expect(matchFields('HKQuantityTypeIdentifierBodyMass', [field('a', 'Poids', 'kg')])).toEqual({ value: 'a' });
    expect(matchFields('HKQuantityTypeIdentifierBodyMass', [])).toEqual({ value: null });
    expect(matchFields('sleep', [field('a', 'x')])).toEqual({});
  });
  it('passes over a field whose unit cannot hold the value', () => {
    const mass = 'HKQuantityTypeIdentifierBodyMass';
    const fields = [field('a', 'Tour', 'cm'), field('b', 'Poids', '[lb_av]')];
    expect(matchFields(mass, fields)).toEqual({ value: 'b' });
    expect(matchFields('bp', [field('a', 'Haut', 'km'), field('b', 'Bas', 'km')])).toEqual({
      systolic: null,
      diastolic: null,
    });
    // A type the catalog gives no unit: that of its samples counts.
    const water = [field('a', 'Distance', 'km'), field('b', 'Eau', 'L')];
    expect(matchFields('HKQuantityTypeIdentifierDietaryWater', water, 'mL')).toEqual({ value: 'b' });
    // A choice remembered from before.
    expect(keepFitting(mass, 'kg', { value: 'a' }, fields)).toEqual({ value: null });
    expect(keepFitting(mass, 'kg', { value: 'b' }, fields)).toEqual({ value: 'b' });
  });
});

describe('defaultRule', () => {
  it('makes a new tile, grouped as its type asks', () => {
    expect(defaultRule('HKQuantityTypeIdentifierStepCount')).toEqual({
      tile: null,
      aggregation: 'day-sum',
      fields: {},
    });
  });
});

describe('ids and rules', () => {
  it('derives a stable UUID from the tile and the sample', async () => {
    const a = await healthEventId('t1', 'u');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await healthEventId('t1', 'u')).toBe(a);
    expect(await healthEventId('t2', 'u')).not.toBe(a);
    expect(await healthEventId('t1', 'v')).not.toBe(a);
  });

  it('reads what was remembered, and nothing from garbage', () => {
    expect(readRules(JSON.stringify({ bp: { tile: 't', aggregation: 'each', fields: {} } })).bp.tile).toBe('t');
    expect(readRules(null)).toEqual({});
    expect(readRules('{oops')).toEqual({});
    expect(readRules('3')).toEqual({});
    expect(readHealthSource(JSON.stringify({ health: 'bp', uid: 'u', h: 'x' }))?.health).toBe('bp');
    expect(readHealthSource(JSON.stringify({ cal: 'c', uid: 'u' }))).toBeNull();
    expect(readHealthSource('{oops')).toBeNull();
    expect(readHealthSource(null)).toBeNull();
  });
});
