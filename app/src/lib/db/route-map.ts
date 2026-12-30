import type { Attachment } from './attachments';
import type { Sql } from './sql';
import { routeSteps, type Line } from '../io/route-cells';

/**
 * The index behind the map of every route (ADR 0088): each trace file read once into grid steps.
 * Local and derived from the files: never synced nor exported, and erased with them.
 */
export const ROUTE_SCHEMA = `
CREATE TABLE IF NOT EXISTS route_file (
  sha256   TEXT PRIMARY KEY,
  distance REAL,
  duration INTEGER
);
CREATE TABLE IF NOT EXISTS route_step (
  sha256 TEXT NOT NULL,
  ax     INTEGER NOT NULL,
  ay     INTEGER NOT NULL,
  bx     INTEGER NOT NULL,
  by     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS route_step_by_place ON route_step(ax, ay, bx, by, sha256);
CREATE INDEX IF NOT EXISTS route_step_by_end ON route_step(bx, by);
CREATE INDEX IF NOT EXISTS route_step_by_sha ON route_step(sha256);
`;

export interface RouteFilter {
  /** Only the outings of this tile (one sport). */
  tile?: string | null;
  /** Only outings from this instant on (ISO). */
  since?: string | null;
  /** Only outings before this instant (ISO). */
  until?: string | null;
}

/** A rectangle of cells, bounds included. */
export interface CellBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RouteSummary {
  outings: number;
  /** Metres. */
  distance: number;
  bounds: CellBox | null;
  /** Every tile with a route, whatever the filter. */
  tiles: { id: string; name: string; icon: string | null }[];
  /** Every year with a route (local time), the latest first, whatever the filter. */
  years: number[];
}

/** A stretch in cells of the asked level, and how many outings went along it. */
export type Heat = [ax: number, ay: number, bx: number, by: number, outings: number];

export interface Outing {
  event_id: string;
  tile_id: string;
  icon: string | null;
  occurred_at: string;
  distance: number | null;
  duration: number | null;
}

export interface Here {
  total: number;
  first: string | null;
  /** The most recent first. */
  outings: Outing[];
}

/** Somewhere with outings, far enough from the others to be told apart on a map of a whole country. */
export interface Place {
  bounds: CellBox;
  outings: number;
}

/** One row per trace file of a live event; linked events (two sources of one outing) share their outing. */
const ROUTES = `
  SELECT a.sha256 AS sha256, COALESCE(s.id, e.id) AS outing, t.id AS tile_id,
         COALESCE(s.occurred_at, e.occurred_at) AS occurred_at, t.icon AS icon, t.name AS name
  FROM attachment a
  JOIN event e ON e.id = a.event_id AND e.deleted_at IS NULL
  LEFT JOIN event s ON s.id = e.same_as AND s.deleted_at IS NULL
  JOIN tile t ON t.id = COALESCE(s.tile_id, e.tile_id) AND t.deleted_at IS NULL
  WHERE a.kind = 'trace'`;
/** A file read without any way travelled is not an outing on the map. */
const DRAWN = `sha256 IN (SELECT sha256 FROM route_step)`;

/** The size of the area looked for: 2^9 cells, about 14 km at 45°. */
const AREA = 9;

export class RouteMap {
  constructor(private readonly sql: Sql) {}

  private picked({ tile = null, since = null, until = null }: RouteFilter): { from: string; bind: string[] } {
    const where: string[] = [DRAWN];
    const bind: string[] = [];
    if (tile) {
      where.push('tile_id = ?');
      bind.push(tile);
    }
    if (since) {
      where.push('occurred_at >= ?');
      bind.push(since);
    }
    if (until) {
      where.push('occurred_at < ?');
      bind.push(until);
    }
    // Picked once into a table with its key: far quicker to join with the steps than the query.
    this.sql.exec(
      'CREATE TEMP TABLE IF NOT EXISTS route_pick (sha256 TEXT, outing TEXT, tile_id TEXT, icon TEXT, occurred_at TEXT, PRIMARY KEY (sha256, outing)) WITHOUT ROWID',
    );
    this.sql.run('DELETE FROM route_pick');
    this.sql.run(
      `INSERT OR IGNORE INTO route_pick SELECT sha256, outing, tile_id, icon, occurred_at FROM (${ROUTES}) WHERE ${where.join(' AND ')}`,
      bind,
    );
    return { from: 'route_pick', bind: [] };
  }

  /** The trace files not read yet, one per content. */
  todo(): Attachment[] {
    return this.sql.all<Attachment>(
      `SELECT * FROM attachment WHERE kind = 'trace' AND sha256 NOT IN (SELECT sha256 FROM route_file)
       GROUP BY sha256 ORDER BY created_at`,
    );
  }

  /** True when some entry has a trace. */
  any(): boolean {
    return this.sql.all(`SELECT 1 FROM (${ROUTES}) LIMIT 1`).length > 0;
  }

  /** Records what a file holds; a file without any position is recorded empty, so it is not read again. */
  add(sha: string, lines: Line[], distance: number | null, duration: number | null): void {
    // The file may have been erased while the page was reading it.
    if (!this.sql.all('SELECT 1 FROM attachment WHERE sha256 = ? LIMIT 1', [sha]).length) return;
    this.sql.exec('SAVEPOINT route');
    try {
      this.forget(sha);
      const steps = routeSteps(lines, this.travelled());
      this.sql.run('INSERT INTO route_file (sha256, distance, duration) VALUES (?, ?, ?)', [sha, distance, duration]);
      for (let i = 0; i < steps.length; i += 100) {
        const part = steps.slice(i, i + 100);
        this.sql.run(
          `INSERT INTO route_step (sha256, ax, ay, bx, by) VALUES ${part.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
          part.flatMap((s) => [sha, ...s]),
        );
      }
      this.sql.exec('RELEASE route');
    } catch (e) {
      this.sql.exec('ROLLBACK TO route; RELEASE route');
      throw e;
    }
  }

  /** Whether some route read before goes through a cell, so that new ones follow the same line. */
  private travelled(): (x: number, y: number) => boolean {
    const asked = new Map<string, boolean>();
    return (x, y) => {
      const key = `${x},${y}`;
      let found = asked.get(key);
      if (found === undefined) {
        const sql = 'SELECT 1 FROM route_step WHERE (ax = ? AND ay = ?) OR (bx = ? AND by = ?) LIMIT 1';
        found = this.sql.all(sql, [x, y, x, y]).length > 0;
        asked.set(key, found);
      }
      return found;
    };
  }

  forget(sha: string): void {
    this.sql.run('DELETE FROM route_file WHERE sha256 = ?', [sha]);
    this.sql.run('DELETE FROM route_step WHERE sha256 = ?', [sha]);
  }

  /** Drops what was read from files that are gone (the app closed in the middle of an erasure). */
  prune(): void {
    for (const table of ['route_file', 'route_step'])
      this.sql.run(`DELETE FROM ${table} WHERE sha256 NOT IN (SELECT sha256 FROM attachment)`);
  }

  summary(filter: RouteFilter): RouteSummary {
    const { from, bind } = this.picked(filter);
    const [sum] = this.sql.all<{ outings: number; distance: number | null }>(
      `SELECT COUNT(*) AS outings, SUM(distance) AS distance FROM
         (SELECT p.outing, MAX(f.distance) AS distance FROM ${from} p JOIN route_file f ON f.sha256 = p.sha256 GROUP BY p.outing)`,
      bind,
    );
    // Frame the area with the most outings (about 40 km around), not a trip made once far away.
    const [busy] = this.sql.all<{ x: number; y: number }>(
      `SELECT s.ax >> ${AREA} AS x, s.ay >> ${AREA} AS y FROM route_step s JOIN ${from} p ON p.sha256 = s.sha256
       GROUP BY 1, 2 ORDER BY COUNT(DISTINCT p.outing) DESC, COUNT(*) DESC LIMIT 1`,
      bind,
    );
    const [box] = busy
      ? this.sql.all<CellBox>(
          `SELECT MIN(s.ax) AS x0, MIN(MIN(s.ay, s.by)) AS y0, MAX(s.bx) AS x1, MAX(MAX(s.ay, s.by)) AS y1
           FROM route_step s WHERE s.ax BETWEEN ? AND ? AND s.ay BETWEEN ? AND ?
             AND s.sha256 IN (SELECT sha256 FROM ${from})`,
          [
            ...[(busy.x - 1) << AREA, ((busy.x + 2) << AREA) - 1],
            ...[(busy.y - 1) << AREA, ((busy.y + 2) << AREA) - 1],
            ...bind,
          ],
        )
      : [];
    return {
      outings: sum.outings,
      distance: sum.distance ?? 0,
      bounds: box?.x0 == null ? null : box,
      tiles: this.sql.all(`SELECT DISTINCT tile_id AS id, name, icon FROM (${ROUTES}) WHERE ${DRAWN} ORDER BY name`),
      years: this.sql
        .all<{ year: number }>(
          `SELECT DISTINCT CAST(strftime('%Y', occurred_at, 'localtime') AS INTEGER) AS year
           FROM (${ROUTES}) WHERE ${DRAWN} ORDER BY year DESC`,
        )
        .map((r) => r.year),
    };
  }

  /** The places travelled, the busiest first: neighbouring areas make one. */
  places(filter: RouteFilter): Place[] {
    const { from, bind } = this.picked(filter);
    const rows = this.sql.all<{ x: number; y: number; outing: string } & CellBox>(
      `SELECT s.ax >> ${AREA} AS x, s.ay >> ${AREA} AS y, p.outing, MIN(s.ax) AS x0, MIN(MIN(s.ay, s.by)) AS y0,
              MAX(s.bx) AS x1, MAX(MAX(s.ay, s.by)) AS y1
       FROM route_step s JOIN ${from} p ON p.sha256 = s.sha256 GROUP BY 1, 2, 3`,
      bind,
    );
    const areas = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${r.x},${r.y}`;
      const list = areas.get(key);
      if (list) list.push(r);
      else areas.set(key, [r]);
    }
    const places: Place[] = [];
    const busiest = [...areas.keys()].sort((a, b) => areas.get(b)!.length - areas.get(a)!.length);
    for (const start of busiest) {
      if (!areas.has(start)) continue;
      const outings = new Set<string>();
      const bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      // Spread from the busiest area to all those it touches.
      const next = [start];
      while (next.length) {
        const key = next.pop()!;
        const found = areas.get(key);
        if (!found) continue;
        areas.delete(key);
        for (const r of found) {
          outings.add(r.outing);
          bounds.x0 = Math.min(bounds.x0, r.x0);
          bounds.y0 = Math.min(bounds.y0, r.y0);
          bounds.x1 = Math.max(bounds.x1, r.x1);
          bounds.y1 = Math.max(bounds.y1, r.y1);
        }
        const [x, y] = key.split(',').map(Number);
        for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) next.push(`${i},${j}`);
      }
      places.push({ bounds, outings: outings.size });
    }
    return places.sort((a, b) => b.outings - a.outings);
  }

  /** The stretches of an area, in cells `2^coarse` times wider than the grid's. */
  heat(filter: RouteFilter, box: CellBox, coarse: number): Heat[] {
    const { from, bind } = this.picked(filter);
    const k = Math.max(0, Math.floor(coarse));
    // One number per cell, so that the two ends of a coarser stretch stay in one order.
    const a = `((s.ax >> ${k}) * 2097152 + (s.ay >> ${k}))`;
    const b = `((s.bx >> ${k}) * 2097152 + (s.by >> ${k}))`;
    const rows = this.sql.all<{ a: number; b: number; n: number }>(
      `SELECT MIN(${a}, ${b}) AS a, MAX(${a}, ${b}) AS b, COUNT(DISTINCT p.outing) AS n
       FROM route_step s JOIN ${from} p ON p.sha256 = s.sha256
       WHERE s.ax BETWEEN ? AND ? AND s.ay BETWEEN ? AND ? AND ${a} <> ${b}
       GROUP BY 1, 2`,
      [...bind, box.x0, box.x1, box.y0, box.y1],
    );
    const xy = (v: number): [number, number] => [Math.floor(v / 2097152), v % 2097152];
    return rows.map((r) => [...xy(r.a), ...xy(r.b), r.n]);
  }

  /** The outings that passed within an area. */
  here(filter: RouteFilter, box: CellBox, limit = 50): Here {
    const { from, bind } = this.picked(filter);
    const found = `
      SELECT p.outing AS event_id, p.tile_id, p.icon, p.occurred_at, MAX(f.distance) AS distance,
             MAX(f.duration) AS duration
      FROM ${from} p JOIN route_file f ON f.sha256 = p.sha256
      WHERE p.sha256 IN (SELECT sha256 FROM route_step WHERE ax BETWEEN ? AND ? AND ay BETWEEN ? AND ?)
      GROUP BY p.outing`;
    const args = [...bind, box.x0, box.x1, box.y0, box.y1];
    const [head] = this.sql.all<{ total: number; first: string | null }>(
      `SELECT COUNT(*) AS total, MIN(occurred_at) AS first FROM (${found})`,
      args,
    );
    return {
      total: head.total,
      first: head.first,
      outings: this.sql.all<Outing>(`${found} ORDER BY p.occurred_at DESC LIMIT ${Math.floor(limit)}`, args),
    };
  }
}
