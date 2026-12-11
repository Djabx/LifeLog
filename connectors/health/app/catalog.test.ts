import { describe, expect, it } from 'vitest';
import {
  categoryLabel,
  defaultAggregation,
  humanize,
  iconOf,
  keyOfRecord,
  kindOfKey,
  normalize,
  slotsOf,
  workoutKey,
} from './catalog';

describe('catalog', () => {
  it('puts both blood pressure samples under one key, and sorts the other types', () => {
    expect(keyOfRecord('HKQuantityTypeIdentifierBloodPressureSystolic')).toEqual({ key: 'bp', kind: 'bp' });
    expect(keyOfRecord('HKQuantityTypeIdentifierBloodPressureDiastolic')?.key).toBe('bp');
    expect(keyOfRecord('HKCategoryTypeIdentifierSleepAnalysis')).toEqual({ key: 'sleep', kind: 'sleep' });
    expect(keyOfRecord('HKQuantityTypeIdentifierStepCount')).toEqual({
      key: 'HKQuantityTypeIdentifierStepCount',
      kind: 'quantity',
    });
    expect(keyOfRecord('HKCategoryTypeIdentifierMindfulSession')?.kind).toBe('category');
    expect(keyOfRecord('HKDataTypeSomething')).toBeNull();
    expect(kindOfKey(workoutKey('HKWorkoutActivityTypeRunning'))).toBe('workout');
    expect(kindOfKey('HKCategoryTypeIdentifierMindfulSession')).toBe('category');
  });

  it('writes readable names', () => {
    expect(humanize('HKQuantityTypeIdentifierBodyMass')).toBe('Body mass');
    expect(humanize('HKQuantityTypeIdentifierHeartRateVariabilitySDNN')).toBe('Heart rate variability sdnn');
    expect(humanize(workoutKey('HKWorkoutActivityTypeHighIntensityIntervalTraining'))).toBe(
      'High intensity interval training',
    );
    expect(humanize('')).toBe('');
    expect(categoryLabel('HKCategoryValueNotApplicable')).toBe('Not applicable');
    expect(categoryLabel(null)).toBeNull();
  });

  it('groups by day what floods the file, and keeps the rest one by one', () => {
    expect(defaultAggregation('HKQuantityTypeIdentifierStepCount')).toBe('day-sum');
    expect(defaultAggregation('HKQuantityTypeIdentifierHeartRate')).toBe('day-avg');
    expect(defaultAggregation('HKQuantityTypeIdentifierBodyMass')).toBe('each');
    expect(defaultAggregation('bp')).toBe('each');
  });

  it('gives each kind its values', () => {
    expect(slotsOf(workoutKey('x')).map((s) => s.id)).toEqual(['distance', 'duration', 'energy']);
    expect(slotsOf('bp').map((s) => s.unit)).toEqual(['mmHg', 'mmHg']);
    expect(slotsOf('sleep')).toEqual([]);
    expect(slotsOf('HKQuantityTypeIdentifierBodyMass')[0]).toMatchObject({ id: 'value', unit: 'kg' });
    expect(slotsOf('HKQuantityTypeIdentifierStepCount')[0].unit).toBeNull();
    expect(slotsOf('HKQuantityTypeIdentifierWhatever')[0].unit).toBeNull();
    expect(iconOf('sleep')).toBe('😴');
    expect(iconOf('workout:Unknown')).toBe('🏅');
    expect(iconOf('HKQuantityTypeIdentifierWhatever')).toBe('❤️‍🩹');
  });

  it('converts usual units and keeps the others', () => {
    expect(normalize(160, 'lb').value).toBeCloseTo(72.5747792);
    expect(normalize(160, 'lb').unit).toBe('kg');
    expect(normalize(1.8, 'm').value).toBeCloseTo(180);
    expect(normalize(10, 'mi').unit).toBe('km');
    expect(normalize(212, 'degF')).toEqual({ value: 100, unit: '°C' });
    expect(normalize(20, 'degC')).toEqual({ value: 20, unit: '°C' });
    expect(normalize(418.4, 'kJ').value).toBeCloseTo(100);
    expect(normalize(60, 'count/min')).toEqual({ value: 60, unit: 'bpm' });
    expect(normalize(0.97, '%')).toEqual({ value: 97, unit: '%' });
    expect(normalize(97, '%')).toEqual({ value: 97, unit: '%' });
    expect(normalize(5, 'mmHg')).toEqual({ value: 5, unit: 'mmHg' });
    expect(normalize(500, 'g')).toEqual({ value: 0.5, unit: 'kg' });
    expect(normalize(12, 'st').unit).toBe('kg');
    expect(normalize(70, 'in').unit).toBe('cm');
    expect(normalize(6, 'ft').unit).toBe('cm');
    expect(normalize(50, 'Cal')).toEqual({ value: 50, unit: 'kcal' });
  });
});
