import type { TileSize, Tracker } from '../types';
import type { Display } from './display';

export const TILE_SIZES: readonly TileSize[] = ['small', 'normal', 'wide', 'tall'];

/** Objectif assez petit pour être montré en bâtons (voir la tuile). */
export const TALLY_MAX = 15;

/**
 * Taille de la tuile d'un compteur sur l'accueil. Choisie par l'utilisateur, ou
 * automatiquement selon ce que la tuile affiche : large pour le temps depuis la dernière
 * fois, les périodes et la dernière mesure (avec sa courbe), haute pour un petit objectif
 * (les bâtons), normale sinon.
 */
export function tileSize(tracker: Pick<Tracker, 'tile' | 'goal_count' | 'span'>, display: Display): TileSize {
  if (tracker.tile && TILE_SIZES.includes(tracker.tile)) return tracker.tile;
  if (display.kind === 'since' || display.kind === 'span') return 'wide';
  if (display.kind === 'measure' && display.agg !== 'sum') return 'wide';
  if (display.kind === 'goal' && tracker.span !== 1 && tracker.goal_count && tracker.goal_count > 0 && tracker.goal_count <= TALLY_MAX) return 'tall';
  return 'normal';
}
