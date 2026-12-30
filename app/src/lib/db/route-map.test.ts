import { beforeEach, describe, expect, it } from 'vitest';
import { rawApi, resetDb } from '../../test/db';
import { memorySql } from '../../test/sqlite';
import { Attachments } from './attachments';
import { MemoryBlobs } from './blobs';
import { Store } from './store';
import { CELLS, cellOf, routeLines, routeSteps, type Step } from '../io/route-cells';
import type { Api } from './api';

const at = (lat: number, lon: number) => ({ lat, lon, ele: null, time: null });
const line = [at(48, 2), at(48.001, 2), at(48.002, 2)];
const everywhere = { x0: 0, y0: 0, x1: CELLS, y1: CELLS };
const enc = (s: string) => new TextEncoder().encode(s);

/** What a tile takes besides its name. */
const base = {
  icon: null,
  color: null,
  polarity: 'good' as const,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

describe('routeSteps', () => {
  const steps = (points: ReturnType<typeof at>[]) => routeSteps(routeLines(points));

  it('walks the grid without holes, once each way, and skips a lost signal', () => {
    const found = steps(line);
    expect(found.length).toBeGreaterThan(5);
    expect(steps([...line, ...line.slice().reverse()])).toHaveLength(found.length);
    for (const [ax, ay, bx, by] of found) expect(Math.max(bx - ax, Math.abs(by - ay))).toBe(1);
    expect(steps([at(48, 2), at(48.1, 2)])).toEqual([]);
    expect(steps([])).toEqual([]);
  });

  it('cuts a route between two close points that are far apart on the grid', () => {
    const west = [at(-17, 179.996), at(-17, 179.998)];
    const east = [at(-17, -179.998), at(-17, -179.996)];
    // Across the 180th meridian: both sides are drawn, not the way round the world.
    expect(routeLines([...west, ...east])).toHaveLength(2);
    expect(steps([...west, ...east])).toHaveLength(steps(west).length + steps(east).length);
    // Next to a pole, and with a longitude out of range.
    expect(steps([at(89.9999, 0), at(89.9999, 170)])).toEqual([]);
    expect(steps([at(48, 2), at(48, 2 + 360 * 1000)])).toEqual([]);
    // As far north as the grid goes, a short jump is still a way travelled.
    expect(routeLines([at(85, 10), at(85, 10.05)])).toHaveLength(1);
  });

  it('keeps one line for a street that runs along the edge of two cells', () => {
    // 100 positions straight up an edge, a little on one side then the other.
    const noisy: [number, number][] = Array.from({ length: 100 }, (_, i) => [50 + (i % 2 ? 0.2 : -0.2), 10 + i / 4]);
    const columns = (steps: Step[]) => new Set(steps.flatMap(([ax, , bx]) => [ax, bx]));
    const one = routeSteps([noisy]);
    expect(columns(one).size).toBe(1);
    // A later outing on the other side of the edge follows the first.
    const cells = new Set(one.flatMap(([ax, ay, bx, by]) => [`${ax},${ay}`, `${bx},${by}`]));
    const other = noisy.map(([x, y]): [number, number] => [100 - x + 0.1, y]);
    expect(columns(routeSteps([other], (x, y) => cells.has(`${x},${y}`)))).toEqual(columns(one));
  });
});

describe('route index', () => {
  let api: Api;
  let tile: string;
  beforeEach(async () => {
    await resetDb();
    api = await rawApi();
    tile = (await api.saveTile({ ...base, name: 'Run' }, [])).id;
  });

  async function outing(occurred_at: string, content: string) {
    const e = await api.saveEvent({ tile_id: tile, occurred_at });
    const a = await api.addAttachment(e.id, { name: 'r.gpx', mime: '', bytes: enc(content) });
    return { e, a };
  }

  it('counts outings per stretch, once for linked events, within a period', async () => {
    const one = await outing('2024-05-01T08:00:00.000Z', 'one');
    const two = await outing('2026-05-01T08:00:00.000Z', 'two');
    expect(api.hasRoutes()).toBe(true);
    expect(api.routesToRead()).toHaveLength(2);
    api.addRoute(one.a.sha256, routeLines(line), 1000, 60_000);
    api.addRoute(two.a.sha256, routeLines(line), 1200, null);
    expect(api.routesToRead()).toEqual([]);

    const heat = api.routeHeat({}, everywhere, 0);
    expect(new Set(heat.map((h) => h[4]))).toEqual(new Set([2]));
    expect(api.routeHeat({}, everywhere, 2).length).toBeLessThan(heat.length);
    expect(api.routeSummary({})).toMatchObject({ outings: 2, distance: 2200, tiles: [{ name: 'Run' }] });
    expect(api.routeSummary({ since: '2025-01-01' }).outings).toBe(1);
    expect(api.routeSummary({ tile: 'other' })).toMatchObject({ outings: 0, bounds: null });
    expect(api.routeSummary({ tile })).toMatchObject({ outings: 2, years: [2026, 2024] });
    expect(api.routeSummary({ until: '2025-01-01' }).outings).toBe(1);

    const [x, y] = cellOf(line[1]).map(Math.floor);
    const here = api.routesHere({}, { x0: x - 1, y0: y - 1, x1: x + 1, y1: y + 1 });
    expect(here).toMatchObject({ total: 2, first: one.e.occurred_at });
    expect(here.outings.map((o) => o.event_id)).toEqual([two.e.id, one.e.id]);

    // Two sources of the same outing.
    await api.linkEvents(one.e.id, two.e.id);
    expect(api.routeSummary({}).outings).toBe(1);
    expect(new Set(api.routeHeat({}, everywhere, 0).map((h) => h[4]))).toEqual(new Set([1]));
  });

  it('frames the area visited most, not a trip made far away', async () => {
    const far = [at(10, 100), at(10.001, 100)];
    for (const [name, points] of [
      ['a', line],
      ['b', line],
      ['c', far],
    ] as const) {
      const { a } = await outing('2026-05-01T08:00:00.000Z', name);
      api.addRoute(a.sha256, routeLines(points), 100, null);
    }
    const { bounds, outings } = api.routeSummary({});
    expect(outings).toBe(3);
    expect(bounds!.x1 - bounds!.x0).toBeLessThan(100);
    const places = api.routePlaces({});
    expect(places.map((p) => p.outings)).toEqual([2, 1]);
    expect(places[0].bounds).toEqual(bounds);
  });

  it('drops at startup what was read from a file that is gone', async () => {
    const sql = await memorySql();
    new Store(sql);
    sql.run("INSERT INTO route_file (sha256) VALUES ('gone')");
    sql.run("INSERT INTO route_step VALUES ('gone', 1, 1, 2, 2)");
    await new Attachments(sql, new MemoryBlobs()).sweep(true);
    expect(sql.all('SELECT * FROM route_file')).toEqual([]);
    expect(sql.all('SELECT * FROM route_step')).toEqual([]);
  });

  it('forgets the places with the file', async () => {
    const { e, a } = await outing('2026-05-01T08:00:00.000Z', 'one');
    api.addRoute(a.sha256, routeLines(line), 1000, null);
    await api.removeAttachment(a.id);
    expect(api.routeHeat({}, everywhere, 0)).toEqual([]);
    expect(api.hasRoutes()).toBe(false);
    // Read by the page after the file went: not kept.
    api.addRoute(a.sha256, routeLines(line), 1000, null);
    expect(api.routeHeat({}, everywhere, 0)).toEqual([]);

    const again = await api.addAttachment(e.id, { name: 'r.gpx', mime: '', bytes: enc('two') });
    api.addRoute(again.sha256, routeLines(line), 1000, null);
    await api.deleteEvent(e.id);
    expect(api.routeSummary({}).outings).toBe(0);
    await api.purgeEvent(e.id);
    expect(api.routeHeat({}, everywhere, 0)).toEqual([]);
  });
});
