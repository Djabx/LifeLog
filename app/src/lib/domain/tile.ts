import type { TileSize, Tile } from '../types';
import type { Display } from './display';

export const TILE_SIZES: readonly TileSize[] = ['small', 'normal', 'wide', 'tall'];

/** Goal small enough to be shown as tally sticks (see the tile). */
export const TALLY_MAX = 15;

/**
 * Size of a tile's tile on the home screen. Chosen by the user, or
 * automatically from what the tile shows: wide for the time since the last
 * time, spans and the last measure (with its curve), tall for a small goal
 * (the sticks), normal otherwise.
 */
export function tileSize(tile: Pick<Tile, 'size' | 'goal_count' | 'span'>, display: Display): TileSize {
  if (tile.size && TILE_SIZES.includes(tile.size)) return tile.size;
  if (display.kind === 'since' || display.kind === 'span') return 'wide';
  if (display.kind === 'measure' && display.agg !== 'sum') return 'wide';
  if (
    display.kind === 'goal' &&
    tile.span !== 1 &&
    tile.goal_count &&
    tile.goal_count > 0 &&
    tile.goal_count <= TALLY_MAX
  )
    return 'tall';
  return 'normal';
}
