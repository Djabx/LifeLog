/** Builds small Apple Health exports for tests: the XML and the zip around it. */

export interface Rec {
  type: string;
  value: string;
  unit?: string;
  start: string;
  end?: string;
  source?: string;
}

export const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function recordXml(r: Rec): string {
  const end = r.end ?? r.start;
  return `<Record type="${r.type}" sourceName="${attr(r.source ?? 'iPhone')}" sourceVersion="17" ${r.unit ? `unit="${r.unit}" ` : ''}creationDate="${end}" startDate="${r.start}" endDate="${end}" value="${r.value}"/>`;
}

export const HEAD = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 14 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary)*)>
<!ATTLIST HealthData locale CDATA #REQUIRED>
]>
<HealthData locale="fr_FR">
 <ExportDate value="2026-12-03 22:00:00 +0100"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01"/>
`;

export const sampleXml = (extra = ''): string =>
  HEAD +
  [
    recordXml({
      type: 'HKQuantityTypeIdentifierBodyMass',
      value: '72.4',
      unit: 'kg',
      start: '2026-12-01 07:31:10 +0100',
      source: 'Withings',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierBodyMass',
      value: '160',
      unit: 'lb',
      start: '2026-12-02 07:30:00 +0100',
      source: 'Withings',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierBloodPressureSystolic',
      value: '122',
      unit: 'mmHg',
      start: '2026-12-02 08:00:00 +0100',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierBloodPressureDiastolic',
      value: '78',
      unit: 'mmHg',
      start: '2026-12-02 08:00:00 +0100',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierStepCount',
      value: '4000',
      unit: 'count',
      start: '2026-12-02 09:00:00 +0100',
      end: '2026-12-02 10:00:00 +0100',
      source: 'Apple Watch',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierStepCount',
      value: '3000',
      unit: 'count',
      start: '2026-12-02 11:00:00 +0100',
      end: '2026-12-02 12:00:00 +0100',
      source: 'Apple Watch',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierStepCount',
      value: '5000',
      unit: 'count',
      start: '2026-12-02 09:00:00 +0100',
      end: '2026-12-02 12:00:00 +0100',
      source: 'iPhone',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierHeartRate',
      value: '60',
      unit: 'count/min',
      start: '2026-12-02 09:00:00 +0100',
    }),
    recordXml({
      type: 'HKQuantityTypeIdentifierHeartRate',
      value: '70',
      unit: 'count/min',
      start: '2026-12-02 15:00:00 +0100',
    }),
    recordXml({
      type: 'HKCategoryTypeIdentifierSleepAnalysis',
      value: 'HKCategoryValueSleepAnalysisAsleepCore',
      start: '2026-12-01 23:10:00 +0100',
      end: '2026-12-02 03:00:00 +0100',
      source: 'Apple Watch',
    }),
    recordXml({
      type: 'HKCategoryTypeIdentifierSleepAnalysis',
      value: 'HKCategoryValueSleepAnalysisAwake',
      start: '2026-12-02 03:00:00 +0100',
      end: '2026-12-02 03:10:00 +0100',
      source: 'Apple Watch',
    }),
    recordXml({
      type: 'HKCategoryTypeIdentifierSleepAnalysis',
      value: 'HKCategoryValueSleepAnalysisAsleepREM',
      start: '2026-12-02 03:10:00 +0100',
      end: '2026-12-02 06:55:00 +0100',
      source: 'Apple Watch',
    }),
    recordXml({
      type: 'HKCategoryTypeIdentifierSleepAnalysis',
      value: 'HKCategoryValueSleepAnalysisInBed',
      start: '2026-12-01 23:00:00 +0100',
      end: '2026-12-02 07:00:00 +0100',
      source: 'iPhone',
    }),
    `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="47.2" durationUnit="min" sourceName="Apple Watch" sourceVersion="10" creationDate="2026-12-03 18:50:00 +0100" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 18:47:12 +0100">
  <MetadataEntry key="HKIndoorWorkout" value="0"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 18:47:12 +0100" sum="8.4" unit="km"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2026-12-03 18:00:00 +0100" endDate="2026-12-03 18:47:12 +0100" sum="520" unit="kcal"/>
  <WorkoutRoute sourceName="Apple Watch"><FileReference path="/workout-routes/route_2026-12-03_6.00pm.gpx"/></WorkoutRoute>
</Workout>`,
    extra,
  ].join('\n') +
  '\n</HealthData>\n';

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A zip with the given files, deflated unless `store` is true. */
export async function makeZip(files: Record<string, string>, store = false): Promise<Blob> {
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = new TextEncoder().encode(text);
    const data = store
      ? raw
      : await collect(
          new Blob([raw as BlobPart])
            .stream()
            .pipeThrough(
              new CompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
            ),
        );
    const n = new TextEncoder().encode(name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, store ? 0 : 8, true);
    local.setUint32(14, crc32(raw), true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, n.length, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(10, store ? 0 : 8, true);
    c.setUint32(16, crc32(raw), true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    dir.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = dir.reduce((s, d) => s + d.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(files).length, true);
  end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}

export const sampleZip = async (extra = '') =>
  makeZip({ 'apple_health_export/export.xml': sampleXml(extra), 'apple_health_export/export_cda.xml': '<x/>' });
