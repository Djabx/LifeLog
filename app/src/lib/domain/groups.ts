import type { Tracker } from '../types';

/** The group names in use, in the order they first appear among the trackers. */
export function groupNames(trackers: readonly Pick<Tracker, 'grp'>[]): string[] {
  const seen: string[] = [];
  for (const tr of trackers) if (tr.grp && !seen.includes(tr.grp)) seen.push(tr.grp);
  return seen;
}

/** Home filter: null = every tracker, otherwise only the trackers of that group. */
export function inGroup<T extends Pick<Tracker, 'grp'>>(trackers: readonly T[], group: string | null): T[] {
  return group === null ? [...trackers] : trackers.filter((tr) => tr.grp === group);
}
