/** A route as the steps it makes on a grid, for the map of every route (ADR 0088). */

import { haversine, mercator, type TrackPoint } from './track';

/** Web Mercator level of the grid: about 27 m per cell at 45° of latitude. */
export const CELL_LEVEL = 20;
export const CELLS = 2 ** CELL_LEVEL;
/** A longer jump between two points is a pause or a lost signal, not a way travelled. */
const GAP = 500;
/**
 * The same in cells: at the last latitude of the grid (85°) `GAP` is about 150 of them. Close points
 * can be much further apart on the grid (across the 180th meridian, next to a pole), and walking
 * between them would go round the world.
 */
const JUMP = 200;
/** A position this close to the middle of a cell already travelled (in cells) belongs to it. */
const REACH = 1;
/** A route stays in its row or column until it is this far from the middle of it (in cells). */
const HOLD = 0.8;

/**
 * How many cells a step can cross, each way. A position is less than 1 cell from the middle of the
 * cell it is given (`HOLD`, `REACH`), and two positions walked in a row at most 0.5 apart.
 */
export const STEP_MAX = 2;

/** One step between two neighbouring cells, the lower one first: `[ax, ay, bx, by]`. */
export type Step = [number, number, number, number];
/** A stretch travelled without a gap, in cells with decimals. */
export type Line = [x: number, y: number][];

/** The position in cells, with decimals. */
export function cellOf(p: Pick<TrackPoint, 'lat' | 'lon'>): [number, number] {
  const [x, y] = mercator(p);
  return [x * CELLS, y * CELLS];
}

/** The route cut where the signal was lost. */
export function routeLines(points: TrackPoint[]): Line[] {
  const lines: Line[] = [];
  points.forEach((p, i) => {
    const cell = cellOf(p);
    const prev = lines.at(-1)?.at(-1);
    const far = !prev || Math.max(Math.abs(cell[0] - prev[0]), Math.abs(cell[1] - prev[1])) > JUMP;
    if (far || haversine(points[i - 1], p) > GAP) lines.push([]);
    lines[lines.length - 1].push(cell);
  });
  return lines;
}

/**
 * Every step of the lines, once each whatever the direction and the number of laps. A position near
 * a cell already travelled (by this route, or one of those `known` tells) stays in it: without
 * that, GPS noise along the edge of two cells draws one street twice, each with half the outings.
 */
export function routeSteps(lines: Line[], known: (x: number, y: number) => boolean = () => false): Step[] {
  const mine = new Set<string>();
  const travelled = (x: number, y: number) => mine.has(`${x},${y}`) || known(x, y);
  const snap = (fx: number, fy: number, prev: [number, number] | null): [number, number] => {
    const x = prev && Math.abs(fx - prev[0] - 0.5) < HOLD ? prev[0] : Math.floor(fx);
    const y = prev && Math.abs(fy - prev[1] - 0.5) < HOLD ? prev[1] : Math.floor(fy);
    if (travelled(x, y)) return [x, y];
    let best: [number, number] = [x, y];
    let reach = REACH;
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        const d = Math.hypot(fx - i - 0.5, fy - j - 0.5);
        if (d < reach && travelled(i, j)) {
          reach = d;
          best = [i, j];
        }
      }
    }
    return best;
  };
  const steps = new Map<string, Step>();
  for (const line of lines) {
    let prev: [number, number] | null = null;
    let from = line[0];
    for (const to of line) {
      // Walk the segment so that far-apart positions leave no hole.
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) * 2));
      for (let s = 1; s <= n; s++) {
        const [x, y] = snap(from[0] + ((to[0] - from[0]) * s) / n, from[1] + ((to[1] - from[1]) * s) / n, prev);
        mine.add(`${x},${y}`);
        if (prev && (x !== prev[0] || y !== prev[1])) {
          const [px, py]: [number, number] = prev;
          const step: Step = x < px || (x === px && y < py) ? [x, y, px, py] : [px, py, x, y];
          steps.set(step.join(), step);
        }
        prev = [x, y];
      }
      from = to;
    }
  }
  return [...steps.values()];
}
