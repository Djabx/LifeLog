import { describe, expect, it } from 'vitest';
import { defaultRule, healthEventId, healthItems, matchFields, newTracker, readHealthSource, readRules } from './plan';
import type { TrackerField } from '@app/lib/types';

const field = (id: string, name: string, unit: string | null = null): TrackerField => ({
  id,
  tracker_id: 't',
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
});

describe('newTracker', () => {
  it('makes a neutral tracker, entered by import, with the measures of the type', () => {
    const n = newTracker('bp', 'Blood pressure', (id, f) => `${f}!${id}`);
    expect(n.tracker).toMatchObject({ name: 'Blood pressure', icon: '🩺', polarity: 'neutral', span: null, manual: 0 });
    expect(n.fields).toEqual([
      { name: 'Systolic!systolic', unit: 'mmHg' },
      { name: 'Diastolic!diastolic', unit: 'mmHg' },
    ]);
    expect(newTracker('sleep', 'Sleep').tracker.span).toBe(1);
    expect(newTracker('workout:HKWorkoutActivityTypeRunning', 'Run').fields.map((f) => f.name)).toEqual([
      'Distance',
      'Duration',
      'Energy',
    ]);
  });
  it('has a default rule', () => {
    expect(defaultRule('HKQuantityTypeIdentifierStepCount')).toEqual({
      tracker: null,
      aggregation: 'day-sum',
      fields: {},
    });
  });
});

describe('ids and rules', () => {
  it('derives a stable UUID from the tracker and the sample', async () => {
    const a = await healthEventId('t1', 'u');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await healthEventId('t1', 'u')).toBe(a);
    expect(await healthEventId('t2', 'u')).not.toBe(a);
    expect(await healthEventId('t1', 'v')).not.toBe(a);
  });

  it('reads what was remembered, and nothing from garbage', () => {
    expect(readRules(JSON.stringify({ bp: { tracker: 't', aggregation: 'each', fields: {} } })).bp.tracker).toBe('t');
    expect(readRules(null)).toEqual({});
    expect(readRules('{oops')).toEqual({});
    expect(readRules('3')).toEqual({});
    expect(readHealthSource(JSON.stringify({ health: 'bp', uid: 'u', h: 'x' }))?.health).toBe('bp');
    expect(readHealthSource(JSON.stringify({ cal: 'c', uid: 'u' }))).toBeNull();
    expect(readHealthSource('{oops')).toBeNull();
    expect(readHealthSource(null)).toBeNull();
  });
});

describe('healthItems', () => {
  const entry = {
    uid: 'u1',
    start: '2026-12-02T07:00:00.000Z',
    end: '2026-12-02T08:00:00.000Z',
    tz: 60,
    values: { systolic: 122, diastolic: 78 },
    note: null,
  };

  it('writes the values in the chosen fields, and drops the end of an instant', async () => {
    const [it] = await healthItems('t', 'bp', [entry], { systolic: 'fa', diastolic: null }, false);
    expect(it).toMatchObject({ key: 'bp', uid: 'u1', end: null, tz_offset: 60, measures: { fa: 122 } });
    expect(it.id).toBe(await healthEventId('t', 'u1'));
  });
  it('keeps the end of a period, and has no measures when none is kept', async () => {
    const [it] = await healthItems('t', 'sleep', [{ ...entry, values: {} }], {}, true);
    expect(it).toMatchObject({ end: '2026-12-02T08:00:00.000Z', measures: null });
  });
  it('changes its fingerprint when the values change', async () => {
    const [a] = await healthItems('t', 'bp', [entry], { systolic: 'fa' }, false);
    const [b] = await healthItems('t', 'bp', [{ ...entry, values: { systolic: 125 } }], { systolic: 'fa' }, false);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('importInBatches', () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `i${i}` }) as unknown as import('./plan').HealthItem);
  it('sends batches, adds the summaries up and reports progress', async () => {
    const { importInBatches } = await import('./plan');
    const sizes: number[] = [];
    const ratios: number[] = [];
    const sum = await importInBatches(
      mk(5),
      async (b) => (sizes.push(b.length), { added: b.length, updated: 0, unchanged: 0, skipped: 0 }),
      (r) => ratios.push(r),
      2,
    );
    expect(sizes).toEqual([2, 2, 1]);
    expect(sum.added).toBe(5);
    expect(ratios.at(-1)).toBe(1);
  });
  it('still calls the store once for nothing', async () => {
    const { importInBatches } = await import('./plan');
    let calls = 0;
    await importInBatches([], async () => (calls++, { added: 0, updated: 0, unchanged: 0, skipped: 0 }));
    expect(calls).toBe(1);
  });
});
