import { describe, expect, it } from 'vitest';
import { Collector, Scanner, sleepNights } from './collect';
import { HealthReader } from '../io/health';
import { sampleXml, recordXml } from '../../test/health';

function feed(
  xml: string,
  sink: {
    record: ConstructorParameters<typeof HealthReader>[0];
    workout: ConstructorParameters<typeof HealthReader>[1];
  },
) {
  const r = new HealthReader(sink.record, sink.workout);
  r.write(xml);
}

const scan = (xml = sampleXml()) => {
  const s = new Scanner();
  feed(xml, s);
  return s.result();
};

function collect(keys: string[], filter = {}, xml = sampleXml()) {
  const c = new Collector(new Set(keys), filter);
  feed(xml, c);
  return c;
}

describe('Scanner', () => {
  it('counts what each type holds, with its period and its sources', () => {
    const r = scan();
    expect(r.total).toBe(14);
    expect(r.sources).toEqual(['Apple Watch', 'Withings', 'iPhone']);
    const by = Object.fromEntries(r.types.map((t) => [t.key, t]));
    expect(by.bp.count).toBe(2);
    expect(by.sleep).toMatchObject({ count: 4, sources: ['Apple Watch', 'iPhone'] });
    expect(by.HKQuantityTypeIdentifierBodyMass).toMatchObject({
      count: 2,
      unit: 'kg',
      first: '2026-12-01T06:31:10.000Z',
      last: '2026-12-02T06:30:00.000Z',
    });
    expect(by['workout:HKWorkoutActivityTypeRunning'].count).toBe(1);
    expect(r.types[0].count).toBeGreaterThanOrEqual(r.types[1].count);
  });

  it('ignores what it does not know', () => {
    const s = new Scanner();
    s.record({ type: 'HKDataTypeWhatever', source: '', unit: '', start: '', end: '', tz: 0, value: null, day: '' });
    expect(s.result().total).toBe(0);
  });
});

describe('Collector', () => {
  it('makes one entry of a workout, with its distance, time and energy', () => {
    const { entries } = collect(['workout:HKWorkoutActivityTypeRunning']).entries(
      'workout:HKWorkoutActivityTypeRunning',
      'each',
    );
    expect(entries).toEqual([
      {
        uid: 'workout|HKWorkoutActivityTypeRunning|2026-12-03T17:00:00.000Z|2026-12-03T17:47:12.000Z|Apple Watch',
        start: '2026-12-03T17:00:00.000Z',
        end: '2026-12-03T17:47:12.000Z',
        tz: 60,
        values: { distance: 8.4, duration: 47.2, energy: 520 },
        note: null,
      },
    ]);
  });

  it('keeps a workout without distance', () => {
    const xml = `<Workout workoutActivityType="HKWorkoutActivityTypeYoga" sourceName="W" startDate="2026-12-04 08:00:00 +0100" endDate="2026-12-04 08:30:00 +0100"/>`;
    const { entries } = collect(['workout:HKWorkoutActivityTypeYoga'], {}, xml).entries(
      'workout:HKWorkoutActivityTypeYoga',
      'each',
    );
    expect(entries[0].values).toEqual({});
  });

  it('pairs systolic and diastolic taken together, and counts the lone one', () => {
    const lone = recordXml({
      type: 'HKQuantityTypeIdentifierBloodPressureSystolic',
      value: '130',
      unit: 'mmHg',
      start: '2026-12-03 08:00:00 +0100',
    });
    const bad = recordXml({
      type: 'HKQuantityTypeIdentifierBloodPressureDiastolic',
      value: 'x',
      start: '2026-12-03 09:00:00 +0100',
    });
    const out = collect(['bp'], {}, sampleXml(lone + bad)).entries('bp', 'each');
    expect(out.entries).toEqual([
      {
        uid: 'bp|2026-12-02T07:00:00.000Z|iPhone',
        start: '2026-12-02T07:00:00.000Z',
        end: null,
        tz: 60,
        values: { systolic: 122, diastolic: 78 },
        note: null,
      },
    ]);
    expect(out.ignored).toBe(1);
  });

  it('converts units and keeps every sample', () => {
    const out = collect(['HKQuantityTypeIdentifierBodyMass']).entries('HKQuantityTypeIdentifierBodyMass', 'each');
    expect(out.entries.map((e) => e.values.value)).toEqual([72.4, 72.57]);
  });

  it('adds up the steps of the day from the source that saw the most, not both', () => {
    const key = 'HKQuantityTypeIdentifierStepCount';
    const out = collect([key]).entries(key, 'day-sum');
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      uid: `day|${key}|2026-12-02`,
      start: '2026-12-02T11:00:00.000Z',
      values: { value: 7000 },
      tz: 60,
    });
    expect(out.ignored).toBe(1);
  });

  it('averages a day', () => {
    const key = 'HKQuantityTypeIdentifierHeartRate';
    expect(collect([key]).entries(key, 'day-avg').entries[0].values.value).toBe(65);
  });

  it('keeps a record that is not a number out of quantities, and notes categories', () => {
    const xml =
      recordXml({ type: 'HKQuantityTypeIdentifierBodyMass', value: '', start: '2026-12-01 07:00:00 +0100' }) +
      recordXml({
        type: 'HKCategoryTypeIdentifierMindfulSession',
        value: 'HKCategoryValueNotApplicable',
        start: '2026-12-01 07:00:00 +0100',
        end: '2026-12-01 07:10:00 +0100',
      }) +
      recordXml({
        type: 'HKCategoryTypeIdentifierMindfulSession',
        value: 'HKCategoryValueNotApplicable',
        start: '2026-12-02 07:00:00 +0100',
      });
    const c = collect(['HKQuantityTypeIdentifierBodyMass', 'HKCategoryTypeIdentifierMindfulSession'], {}, xml);
    expect(c.entries('HKQuantityTypeIdentifierBodyMass', 'each').entries).toEqual([]);
    const cat = c.entries('HKCategoryTypeIdentifierMindfulSession', 'each').entries;
    expect(cat.map((e) => [e.note, e.end])).toEqual([
      ['Not applicable', '2026-12-01T06:10:00.000Z'],
      ['Not applicable', null],
    ]);
  });

  it('only keeps the days and sources asked for', () => {
    const key = 'HKQuantityTypeIdentifierBodyMass';
    expect(collect([key], { from: '2026-12-02' }).entries(key, 'each').entries).toHaveLength(1);
    expect(collect([key], { to: '2026-12-01' }).entries(key, 'each').entries).toHaveLength(1);
    expect(collect([key], { sources: ['iPhone'] }).entries(key, 'each').entries).toHaveLength(0);
    expect(collect([key], { sources: ['Withings'] }).entries(key, 'each').entries).toHaveLength(2);
    expect(collect([key], { sources: [] }).entries(key, 'each').entries).toHaveLength(2);
  });

  it('ignores types that were not chosen', () => {
    expect(collect([]).entries('bp', 'each').entries).toEqual([]);
  });
});

describe('sleepNights', () => {
  const nights = (key = 'sleep') => collect([key]).entries(key, 'each');

  it('makes one period of a night, from the Watch rather than the phone', () => {
    const out = nights();
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      start: '2026-12-01T22:10:00.000Z',
      end: '2026-12-02T05:55:00.000Z',
      tz: 60,
      values: {},
    });
    expect(out.entries[0].uid).toMatch(/^sleep\|.*\|Apple Watch$/);
    // The phone's "in bed" of the same night is a double.
    expect(out.ignored).toBe(1);
  });

  const rec = (value: string, start: string, end: string, source: string) => ({
    type: 'HKCategoryTypeIdentifierSleepAnalysis',
    value,
    start,
    end,
    source,
    unit: '',
    tz: 60,
    day: start.slice(0, 10),
  });
  const asleep = 'HKCategoryValueSleepAnalysisAsleepCore';

  it('splits nights at a long gap, joins a short wake', () => {
    const out = sleepNights([
      rec(asleep, '2026-12-01T22:00:00.000Z', '2026-12-02T01:00:00.000Z', 'Phone'),
      rec(asleep, '2026-12-02T01:30:00.000Z', '2026-12-02T05:00:00.000Z', 'Phone'),
      rec(asleep, '2026-12-02T20:00:00.000Z', '2026-12-03T04:00:00.000Z', 'Phone'),
    ]);
    expect(out.entries.map((e) => [e.start, e.end])).toEqual([
      ['2026-12-01T22:00:00.000Z', '2026-12-02T05:00:00.000Z'],
      ['2026-12-02T20:00:00.000Z', '2026-12-03T04:00:00.000Z'],
    ]);
  });

  it('keeps the source that recorded the most when no one has a Watch', () => {
    const out = sleepNights([
      rec(asleep, '2026-12-01T22:00:00.000Z', '2026-12-02T06:00:00.000Z', 'Long'),
      rec(asleep, '2026-12-01T23:00:00.000Z', '2026-12-02T02:00:00.000Z', 'Short'),
    ]);
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0].uid).toMatch(/Long$/);
    expect(out.ignored).toBe(1);
  });

  it('falls back on "in bed" for exports from before sleep phases', () => {
    const out = sleepNights([
      rec('HKCategoryValueSleepAnalysisInBed', '2026-12-01T22:00:00.000Z', '2026-12-02T06:00:00.000Z', 'Phone'),
    ]);
    expect(out.entries).toHaveLength(1);
    expect(sleepNights([])).toEqual({ entries: [], ignored: 0 });
  });
});
