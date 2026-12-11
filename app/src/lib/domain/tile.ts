import type { TileSize, Tracker } from '../types';
import type { Display } from './display';

export const TILE_SIZES: readonly TileSize[] = ['small', 'normal', 'wide', 'tall'];

/** Goal small enough to be shown as tally sticks (see the tile). */
export const TALLY_MAX = 15;

/**
 * Size of a tracker's tile on the home screen. Chosen by the user, or
 * automatically from what the tile shows: wide for the time since the last
 * time, spans and the last measure (with its curve), tall for a small goal
 * (the sticks), normal otherwise.
 */
export function tileSize(tracker: Pick<Tracker, 'tile' | 'goal_count' | 'span'>, display: Display): TileSize {
  if (tracker.tile && TILE_SIZES.includes(tracker.tile)) return tracker.tile;
  if (display.kind === 'since' || display.kind === 'span') return 'wide';
  if (display.kind === 'measure' && display.agg !== 'sum') return 'wide';
  if (
    display.kind === 'goal' &&
    tracker.span !== 1 &&
    tracker.goal_count &&
    tracker.goal_count > 0 &&
    tracker.goal_count <= TALLY_MAX
  )
    return 'tall';
  return 'normal';
}
