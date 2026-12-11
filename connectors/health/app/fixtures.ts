import { makeZip } from '@app/test/zip';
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

export const sampleZip = async (extra = '') =>
  makeZip({ 'apple_health_export/export.xml': sampleXml(extra), 'apple_health_export/export_cda.xml': '<x/>' });
