/**
 * What the Health types are, and how each one becomes entries: which kind of entry it makes,
 * which values it carries (slots), in which unit, and how often the types that flood the file
 * (steps, heart rate) are grouped.
 */
import type { HealthRecord } from '../io/health';

export type Kind = 'workout' | 'sleep' | 'bp' | 'quantity' | 'category';
/** `each`: one entry per sample. `day-sum` / `day-avg`: one entry per day. */
export type Aggregation = 'each' | 'day-sum' | 'day-avg';

export interface Slot {
  id: string;
  /** Default name of the measure when a tracker is created. */
  name: string;
  unit: string | null;
}

const PREFIXES = [
  'HKQuantityTypeIdentifier',
  'HKCategoryTypeIdentifier',
  'HKDataTypeIdentifier',
  'HKWorkoutActivityType',
];

export const SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis';
export const BP_SYSTOLIC = 'HKQuantityTypeIdentifierBloodPressureSystolic';
export const BP_DIASTOLIC = 'HKQuantityTypeIdentifierBloodPressureDiastolic';

/** The key under which the types are listed: blood pressure is one row, not two. */
export function keyOfRecord(type: string): { key: string; kind: Kind } | null {
  if (type === SLEEP) return { key: 'sleep', kind: 'sleep' };
  if (type === BP_SYSTOLIC || type === BP_DIASTOLIC) return { key: 'bp', kind: 'bp' };
  if (type.startsWith('HKQuantityTypeIdentifier')) return { key: type, kind: 'quantity' };
  if (type.startsWith('HKCategoryTypeIdentifier')) return { key: type, kind: 'category' };
  return null;
}

export const workoutKey = (activity: string) => `workout:${activity}`;

export function kindOfKey(key: string): Kind {
  if (key === 'sleep') return 'sleep';
  if (key === 'bp') return 'bp';
  if (key.startsWith('workout:')) return 'workout';
  return key.startsWith('HKCategoryTypeIdentifier') ? 'category' : 'quantity';
}

/** « HKQuantityTypeIdentifierBodyMass » → « Body mass ». */
export function humanize(id: string): string {
  let s = id;
  for (const p of PREFIXES) if (s.startsWith(p)) s = s.slice(p.length);
  s = s.replace(/^workout:/, '').replace(/^HKWorkoutActivityType/, '');
  const words = s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return words ? words.charAt(0).toUpperCase() + words.slice(1).toLowerCase() : id;
}

/** Keys that have a translated name (`health.type.<name>` in the dictionaries). */
export const KNOWN: Record<string, string> = {
  sleep: 'sleep',
  bp: 'bp',
  'workout:HKWorkoutActivityTypeRunning': 'running',
  'workout:HKWorkoutActivityTypeWalking': 'walking',
  'workout:HKWorkoutActivityTypeCycling': 'cycling',
  'workout:HKWorkoutActivityTypeSwimming': 'swimming',
  'workout:HKWorkoutActivityTypeHiking': 'hiking',
  'workout:HKWorkoutActivityTypeYoga': 'yoga',
  HKQuantityTypeIdentifierStepCount: 'steps',
  HKQuantityTypeIdentifierHeartRate: 'heartRate',
  HKQuantityTypeIdentifierRestingHeartRate: 'restingHeartRate',
  HKQuantityTypeIdentifierBodyMass: 'weight',
  HKQuantityTypeIdentifierHeight: 'height',
  HKQuantityTypeIdentifierBodyMassIndex: 'bmi',
  HKQuantityTypeIdentifierBodyFatPercentage: 'bodyFat',
  HKQuantityTypeIdentifierActiveEnergyBurned: 'activeEnergy',
  HKQuantityTypeIdentifierDistanceWalkingRunning: 'distance',
  HKQuantityTypeIdentifierOxygenSaturation: 'oxygen',
  HKQuantityTypeIdentifierBodyTemperature: 'temperature',
  HKCategoryTypeIdentifierMindfulSession: 'mindful',
};

const ICONS: Record<string, string> = {
  sleep: '😴',
  bp: '🩺',
  running: '🏃',
  walking: '🚶',
  cycling: '🚴',
  swimming: '🏊',
  hiking: '🥾',
  yoga: '🧘',
  steps: '👣',
  heartRate: '❤️',
  restingHeartRate: '❤️',
  weight: '⚖️',
  height: '📏',
  bmi: '⚖️',
  bodyFat: '⚖️',
  activeEnergy: '🔥',
  distance: '📍',
  oxygen: '🫁',
  temperature: '🌡️',
  mindful: '🧘',
};

export const iconOf = (key: string): string => ICONS[KNOWN[key] ?? ''] ?? (kindOfKey(key) === 'workout' ? '🏅' : '❤️‍🩹');

const SUM = new Set([
  'StepCount',
  'ActiveEnergyBurned',
  'BasalEnergyBurned',
  'DistanceWalkingRunning',
  'DistanceCycling',
  'DistanceSwimming',
  'FlightsClimbed',
  'AppleExerciseTime',
  'AppleStandTime',
  'TimeInDaylight',
  'SwimmingStrokeCount',
]);
const AVG = new Set([
  'HeartRate',
  'RestingHeartRate',
  'WalkingHeartRateAverage',
  'HeartRateVariabilitySDNN',
  'OxygenSaturation',
  'RespiratoryRate',
  'WalkingSpeed',
  'WalkingStepLength',
  'EnvironmentalAudioExposure',
  'HeadphoneAudioExposure',
  'VO2Max',
]);

export function defaultAggregation(key: string): Aggregation {
  const short = key.replace('HKQuantityTypeIdentifier', '');
  if (SUM.has(short)) return 'day-sum';
  if (AVG.has(short)) return 'day-avg';
  return 'each';
}

/** The values an entry of this key carries. */
export function slotsOf(key: string): Slot[] {
  switch (kindOfKey(key)) {
    case 'workout':
      return [
        { id: 'distance', name: 'Distance', unit: 'km' },
        { id: 'duration', name: 'Duration', unit: 'min' },
        { id: 'energy', name: 'Energy', unit: 'kcal' },
      ];
    case 'bp':
      return [
        { id: 'systolic', name: 'Systolic', unit: 'mmHg' },
        { id: 'diastolic', name: 'Diastolic', unit: 'mmHg' },
      ];
    case 'quantity':
      return [{ id: 'value', name: 'Value', unit: unitOfKey(key) }];
    default:
      return [];
  }
}

/** Unit written in new measures: the one the values are converted to. */
function unitOfKey(key: string): string | null {
  const short = key.replace('HKQuantityTypeIdentifier', '');
  const U: Record<string, string | null> = {
    BodyMass: 'kg',
    Height: 'cm',
    HeartRate: 'bpm',
    RestingHeartRate: 'bpm',
    ActiveEnergyBurned: 'kcal',
    BasalEnergyBurned: 'kcal',
    DistanceWalkingRunning: 'km',
    DistanceCycling: 'km',
    OxygenSaturation: '%',
    BodyFatPercentage: '%',
    BodyTemperature: '°C',
    AppleExerciseTime: 'min',
  };
  return U[short] ?? null;
}

/** Converts a sample to the unit of its slot (kg, cm, km, kcal, °C, %, bpm); others are kept. */
export function normalize(value: number, unit: string): { value: number; unit: string } {
  switch (unit) {
    case 'lb':
      return { value: value * 0.45359237, unit: 'kg' };
    case 'st':
      return { value: value * 6.35029318, unit: 'kg' };
    case 'g':
      return { value: value / 1000, unit: 'kg' };
    case 'm':
      return { value: value * 100, unit: 'cm' };
    case 'in':
      return { value: value * 2.54, unit: 'cm' };
    case 'ft':
      return { value: value * 30.48, unit: 'cm' };
    case 'mi':
      return { value: value * 1.609344, unit: 'km' };
    case 'degF':
      return { value: ((value - 32) * 5) / 9, unit: '°C' };
    case 'degC':
      return { value, unit: '°C' };
    case 'kJ':
      return { value: value / 4.184, unit: 'kcal' };
    case 'Cal':
      return { value, unit: 'kcal' };
    case 'count/min':
      return { value, unit: 'bpm' };
    case '%':
      return { value: value <= 1 ? value * 100 : value, unit: '%' };
    default:
      return { value, unit };
  }
}

export const isSleepAsleep = (v: string | null) => !!v && /Asleep/.test(v);
export const isSleepInBed = (v: string | null) => !!v && /InBed/.test(v);

/** « HKCategoryValueNotApplicable » → « Not applicable ». */
export function categoryLabel(v: string | null): string | null {
  if (!v) return null;
  return humanize(v.replace(/^HKCategoryValue/, ''));
}

export type { HealthRecord };
