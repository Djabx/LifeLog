import { describe, expect, it, vi } from 'vitest';
import {
  HealthFileError,
  HealthReader,
  decodeEntities,
  parseAppleDate,
  readHealthFile,
  type HealthRecord,
  type HealthWorkout,
} from './file';
import { recordXml, sampleXml, sampleZip } from './fixtures';
import { makeZip } from '@app/test/zip';

function read(xml: string, chunk = 0) {
  const records: HealthRecord[] = [];
  const workouts: HealthWorkout[] = [];
  const r = new HealthReader(
    (x) => records.push(x),
    (w) => workouts.push(w),
  );
  if (chunk) for (let i = 0; i < xml.length; i += chunk) r.write(xml.slice(i, i + chunk));
  else r.write(xml);
  return { records, workouts, reader: r };
}

describe('Apple dates', () => {
  it('reads the instant, the offset and the local day', () => {
    expect(parseAppleDate('2026-12-03 21:40:00 +0100')).toEqual({
      iso: '2026-12-03T20:40:00.000Z',
      tz: 60,
      day: '2026-12-03',
    });
    expect(parseAppleDate('2026-07-01 00:30:00 -0330')).toMatchObject({ tz: -210, day: '2026-07-01' });
    expect(parseAppleDate('yesterday')).toBeNull();
    expect(parseAppleDate('2026-13-45 99:99:99 +0100')).toBeNull();
  });
  it('decodes entities', () => {
    expect(decodeEntities('A &amp; B &lt;&quot;&apos;&gt; &#233; &#xe9; &unknown; &#zz;')).toBe(
      'A & B <"\'> é é &unknown; &#zz;',
    );
  });
});

describe('HealthReader', () => {
  it('reports records and workouts, skipping the header and the DTD', () => {
    const { records, workouts, reader } = read(sampleXml());
    expect(records).toHaveLength(13);
    expect(records[0]).toMatchObject({
      type: 'HKQuantityTypeIdentifierBodyMass',
      source: 'Withings',
      unit: 'kg',
      value: '72.4',
      tz: 60,
      day: '2026-12-01',
    });
    expect(workouts).toHaveLength(1);
    expect(workouts[0]).toMatchObject({
      activity: 'HKWorkoutActivityTypeRunning',
      durationMin: 47.2,
      distanceKm: 8.4,
      energyKcal: 520,
      source: 'Apple Watch',
      day: '2026-12-03',
    });
    expect(reader.elements).toBe(14);
  });

  it('gives the same result however the text is cut', () => {
    const whole = read(sampleXml());
    for (const size of [1, 7, 64, 1000]) {
      const cut = read(sampleXml(), size);
      expect(cut.records).toEqual(whole.records);
      expect(cut.workouts).toEqual(whole.workouts);
    }
  });

  it('reads attributes with entities, quotes and a > inside', () => {
    const { records } = read(
      `<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Ana &amp; Bob's &gt; scale" unit='kg' startDate="2026-12-01 07:00:00 +0100" endDate="2026-12-01 07:00:00 +0100" value="70"/>`,
    );
    expect(records[0].source).toBe("Ana & Bob's > scale");
    expect(records[0].unit).toBe('kg');
  });

  it('prefers the attributes of a workout, converts units, and skips what is unreadable', () => {
    const { workouts, records } = read(
      `<Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="1" durationUnit="hr" totalDistance="10" totalDistanceUnit="mi" totalEnergyBurned="418.4" totalEnergyBurnedUnit="kJ" sourceName="W" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 19:00:00 +0100"><WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" sum="99" unit="km"/></Workout>
       <Workout workoutActivityType="HKWorkoutActivityTypeYoga" sourceName="W" startDate="2026-12-04 08:00:00 +0100" endDate="2026-12-04 08:30:00 +0100"/>
       <Workout workoutActivityType="HKWorkoutActivityTypeSwimming" startDate="bad" endDate="bad"/>
       <Record type="X" startDate="bad" endDate="bad" value="1"/><Record sourceName="no type"/>
       <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceCycling" sum="5" unit="km"/>
       <ActivitySummary dateComponents="2026-12-03"/><Odd =/>`,
    );
    expect(records).toEqual([]);
    expect(workouts[0]).toMatchObject({ durationMin: 60, distanceKm: 16.09344 });
    expect(workouts[0].energyKcal).toBeCloseTo(100);
    expect(workouts[1]).toMatchObject({ activity: 'HKWorkoutActivityTypeYoga', durationMin: null, distanceKm: null });
    expect(workouts).toHaveLength(2);
  });

  it('reads a record that has children, and comments, CDATA and a DTD without brackets', () => {
    const { records } = read(
      `<!DOCTYPE Health><!-- note --><![CDATA[ <Record/> ]]><Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" startDate="2026-12-01 07:00:00 +0100" endDate="2026-12-01 07:00:00 +0100" value="70"><MetadataEntry key="k" value="v"/></Record>`,
    );
    expect(records).toHaveLength(1);
  });
});

describe('readHealthFile', () => {
  it('streams the export of a zip, with progress', async () => {
    const seen: number[] = [];
    let n = 0;
    const elements = await readHealthFile(
      await sampleZip(),
      () => n++,
      () => n++,
      (p) => seen.push(p),
    );
    expect(elements).toBe(14);
    expect(n).toBe(14);
    expect(seen.at(-1)).toBe(1);
  });

  it('also takes the export.xml alone', async () => {
    const xml = Object.assign(
      new Blob([
        sampleXml(
          recordXml({ type: 'HKQuantityTypeIdentifierBodyMass', value: '1', start: '2026-12-05 07:00:00 +0100' }),
        ),
      ]),
      { name: 'export.xml' },
    );
    expect(
      await readHealthFile(
        xml,
        () => {},
        () => {},
      ),
    ).toBe(15);
  });

  it('says what is wrong with a file', async () => {
    await expect(
      readHealthFile(
        new Blob(['hello']),
        () => {},
        () => {},
      ),
    ).rejects.toMatchObject({ code: 'notZip' });
    await expect(
      readHealthFile(
        await makeZip({ 'other.txt': 'x' }),
        () => {},
        () => {},
      ),
    ).rejects.toBeInstanceOf(HealthFileError);
    await expect(
      readHealthFile(
        await makeZip({ 'apple_health_export/export_cda.xml': '<x/>' }),
        () => {},
        () => {},
      ),
    ).rejects.toMatchObject({ code: 'noExport' });
  });

  it('stops when asked to', async () => {
    const abort = new AbortController();
    const onRecord = vi.fn();
    abort.abort();
    await expect(readHealthFile(await sampleZip(), onRecord, () => {}, undefined, abort.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(onRecord).not.toHaveBeenCalled();
  });
});
