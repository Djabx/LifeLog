/**
 * What the screen shows of the Health types the server found: their name and icon, the values they
 * carry (slots) with the unit of a new measure, and how the ones that flood the file (steps, heart
 * rate) are grouped by default. The server has its own catalog, to read them.
 */
export type Kind = 'workout' | 'sleep' | 'bp' | 'quantity' | 'category';
/** `each`: one entry per sample. `day-sum` / `day-avg`: one entry per day. */
export type Aggregation = 'each' | 'day-sum' | 'day-avg';

export interface Slot {
  id: string;
  /** Default name of the measure when a tile is created. */
  name: string;
  unit: string | null;
}

const PREFIXES = [
  'HKQuantityTypeIdentifier',
  'HKCategoryTypeIdentifier',
  'HKDataTypeIdentifier',
  'HKWorkoutActivityType',
];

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
        { id: 'systolic', name: 'Systolic', unit: 'mm[Hg]' },
        { id: 'diastolic', name: 'Diastolic', unit: 'mm[Hg]' },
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
    HeartRate: '/min',
    RestingHeartRate: '/min',
    ActiveEnergyBurned: 'kcal',
    BasalEnergyBurned: 'kcal',
    DistanceWalkingRunning: 'km',
    DistanceCycling: 'km',
    OxygenSaturation: '%',
    BodyFatPercentage: '%',
    BodyTemperature: 'Cel',
    AppleExerciseTime: 'min',
  };
  return U[short] ?? null;
}
