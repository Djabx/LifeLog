import { describe, expect, it } from 'vitest';
import { defaultAggregation, humanize, iconOf, kindOfKey, slotsOf } from './catalog';

describe('catalog', () => {
  it('tells the kind of each key', () => {
    expect(kindOfKey('bp')).toBe('bp');
    expect(kindOfKey('sleep')).toBe('sleep');
    expect(kindOfKey('workout:HKWorkoutActivityTypeRunning')).toBe('workout');
    expect(kindOfKey('HKCategoryTypeIdentifierMindfulSession')).toBe('category');
    expect(kindOfKey('HKQuantityTypeIdentifierStepCount')).toBe('quantity');
  });

  it('writes readable names', () => {
    expect(humanize('HKQuantityTypeIdentifierBodyMass')).toBe('Body mass');
    expect(humanize('HKQuantityTypeIdentifierHeartRateVariabilitySDNN')).toBe('Heart rate variability sdnn');
    expect(humanize('workout:HKWorkoutActivityTypeHighIntensityIntervalTraining')).toBe(
      'High intensity interval training',
    );
    expect(humanize('')).toBe('');
  });

  it('groups by day what floods the file, and keeps the rest one by one', () => {
    expect(defaultAggregation('HKQuantityTypeIdentifierStepCount')).toBe('day-sum');
    expect(defaultAggregation('HKQuantityTypeIdentifierHeartRate')).toBe('day-avg');
    expect(defaultAggregation('HKQuantityTypeIdentifierBodyMass')).toBe('each');
    expect(defaultAggregation('bp')).toBe('each');
  });

  it('gives each kind its values', () => {
    expect(slotsOf('workout:x').map((s) => s.id)).toEqual(['distance', 'duration', 'energy']);
    expect(slotsOf('bp').map((s) => s.unit)).toEqual(['mm[Hg]', 'mm[Hg]']);
    expect(slotsOf('sleep')).toEqual([]);
    expect(slotsOf('HKQuantityTypeIdentifierBodyMass')[0]).toMatchObject({ id: 'value', unit: 'kg' });
    expect(slotsOf('HKQuantityTypeIdentifierStepCount')[0].unit).toBeNull();
    expect(slotsOf('HKQuantityTypeIdentifierWhatever')[0].unit).toBeNull();
    expect(iconOf('sleep')).toBe('😴');
    expect(iconOf('workout:Unknown')).toBe('🏅');
    expect(iconOf('HKQuantityTypeIdentifierWhatever')).toBe('❤️‍🩹');
  });
});
