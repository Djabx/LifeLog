import type { Tracker } from '../types';
import { DAY, addMonths } from './time';
import type { GoalStatus, TrackerStats } from './stats';

export type AchievementKind = 'abstinence' | 'count' | 'streak' | 'goal';

export interface Achievement {
  id: string;
  kind: AchievementKind;
  /** Milestone value (days, months, count, spans). */
  value: number;
  unit: 'day' | 'month' | 'year' | 'event' | 'period';
  unlocked: boolean;
  /** Abstinence: milestone held by the current gap. */
  active: boolean;
  /** Progress towards the milestone, between 0 and 1. */
  progress: number;
}

type Threshold = { value: number; unit: 'day' | 'month' | 'year' };

/**
 * Trophies enabled for this tracker? Yes by default, except for
 * « neutral » trackers (measures like blood pressure or weight), where they make no sense.
 */
export function achievementsEnabled(tracker: Pick<Tracker, 'achievements' | 'polarity'>): boolean {
  if (tracker.achievements === 0 || tracker.achievements === 1) return tracker.achievements === 1;
  return tracker.polarity !== 'neutral';
}

/**
 * Abstinence milestones beyond a year: 2, 3, 5, 10 years, then every 5 years
 * (not a trophy every year for 20 years).
 */
export function yearMilestones(upTo: number): number[] {
  const out = [2, 3, 5, 10];
  let y = 15;
  while (out[out.length - 1] <= upTo) {
    out.push(y);
    y += 5;
  }
  return out.filter((v, i) => i === 0 || out[i - 1] <= upTo);
}

/**
 * Does time without an occurrence earn trophies? Only when the tile counts the time since
 * the last one, for a habit to avoid: a gap in a good habit (meditating) or in an
 * « at least N » goal is a miss, not a success.
 */
export function abstinenceCounts(tracker: Pick<Tracker, 'display_mode' | 'polarity' | 'goal_kind'>): boolean {
  return tracker.display_mode === 'abstinence' && tracker.polarity !== 'good' && tracker.goal_kind !== 'min';
}

const ABSTINENCE: Threshold[] = [
  { value: 1, unit: 'day' },
  { value: 3, unit: 'day' },
  { value: 7, unit: 'day' },
  { value: 14, unit: 'day' },
  { value: 1, unit: 'month' },
  { value: 3, unit: 'month' },
  { value: 6, unit: 'month' },
  { value: 1, unit: 'year' },
];
const COUNTS = [1, 10, 50, 100, 500, 1000];
const STREAKS = [7, 30, 100];
const GOAL_STREAKS = [1, 4, 12, 52];

function reached(th: Threshold, from: number, to: number): boolean {
  if (th.unit === 'day') return to - from >= th.value * DAY;
  return to >= addMonths(from, th.unit === 'month' ? th.value : th.value * 12);
}

function ratio(th: Threshold, from: number, to: number): number {
  const target =
    th.unit === 'day' ? from + th.value * DAY : addMonths(from, th.unit === 'month' ? th.value : th.value * 12);
  return Math.min(1, Math.max(0, (to - from) / (target - from)));
}

/** List of a tracker's achievements, computed from the statistics. */
export function achievements(tracker: Tracker, stats: TrackerStats, goal: GoalStatus | null): Achievement[] {
  const out: Achievement[] = [];
  if (!achievementsEnabled(tracker)) return out;
  // Counting or chaining occurrences is only an achievement for a « good » tracker:
  // smoking 10 cigarettes or taking your blood pressure 10 times does not deserve a trophy.
  const good = tracker.polarity === 'good';

  if (abstinenceCounts(tracker)) {
    // Fixed milestones, then 2, 3, 5, 10 years and every 5 years, up to the next one after the record.
    const longest = stats.longestGap;
    const years = longest ? Math.floor((longest.to - longest.from) / (365.25 * DAY)) : 0;
    const thresholds = [...ABSTINENCE, ...yearMilestones(years).map((value) => ({ value, unit: 'year' as const }))];
    const current = stats.gaps.find((g) => g.current);
    for (const th of thresholds) {
      const unlocked = stats.gaps.some((g) => reached(th, g.from, g.to));
      const active = !!current && reached(th, current.from, current.to);
      out.push({
        id: `abstinence-${th.value}${th.unit[0]}`,
        kind: 'abstinence',
        value: th.value,
        unit: th.unit,
        unlocked,
        active,
        progress: current ? ratio(th, current.from, current.to) : 0,
      });
    }
  }

  for (const n of good ? COUNTS : []) {
    out.push({
      id: `count-${n}`,
      kind: 'count',
      value: n,
      unit: 'event',
      unlocked: stats.count >= n,
      active: false,
      progress: Math.min(1, stats.count / n),
    });
  }

  // Days in a row: for a good habit, whatever its tile shows.
  if (good) {
    for (const n of STREAKS) {
      out.push({
        id: `streak-${n}`,
        kind: 'streak',
        value: n,
        unit: 'day',
        unlocked: stats.longestStreak >= n,
        active: stats.currentStreak >= n,
        progress: Math.min(1, stats.currentStreak / n),
      });
    }
  }

  if (goal) {
    for (const n of GOAL_STREAKS) {
      out.push({
        id: `goal-${n}`,
        kind: 'goal',
        value: n,
        unit: 'period',
        unlocked: goal.bestStreak >= n,
        active: goal.streak >= n,
        progress: Math.min(1, goal.streak / n),
      });
    }
  }
  return out;
}
