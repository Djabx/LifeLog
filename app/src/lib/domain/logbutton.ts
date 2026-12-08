import type { Tracker } from '../types';

/** Entries can be typed by hand: the "Manual" data source is on (it is on unless switched off). */
export function acceptsManual(tr: Pick<Tracker, 'manual'>): boolean {
  return tr.manual !== 0;
}

/**
 * The +1 / start-stop button on the home tile and list row. It needs the Manual source, and can also be
 * switched off on its own in the tracker's display settings. The tracker page ignores that second switch
 * and keeps its button for occasional entries (it only needs `acceptsManual`).
 */
export function showsLogButton(tr: Pick<Tracker, 'manual' | 'hide_log'>): boolean {
  return acceptsManual(tr) && tr.hide_log !== 1;
}
