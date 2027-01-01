import { describe, expect, it } from 'vitest';
import { matchTraceFields, readTraceFile, readTraceSource, traceEventId, traceItems } from './trace-import';
import { Store } from '../db/store';
import { memorySql } from '../../test/sqlite';
import { originOf } from '../origin';

const enc = (s: string) => new TextEncoder().encode(s);
const pt = (lat: number, ele: number, min: number) =>
  `<trkpt lat="${lat}" lon="2"><ele>${ele}</ele><time>2026-12-01T08:${String(min).padStart(2, '0')}:00Z</time></trkpt>`;
const GPX = enc(
  `<gpx><trk><name>Boucle</name><trkseg>${pt(48, 100, 0)}${pt(48.01, 130, 10)}${pt(48.02, 90, 20)}</trkseg></trk></gpx>`,
);
const NO_TIME = enc('<gpx><trk><trkseg><trkpt lat="1" lon="1"/><trkpt lat="1.01" lon="1"/></trkseg></trk></gpx>');
const base = {
  icon: null,
  color: null,
  polarity: 'neutral',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
} as const;

describe('trace import', () => {
  it('reads what a file says', async () => {
    const i = await readTraceFile('a.gpx', GPX, 0);
    expect(i).toMatchObject({
      name: 'a.gpx',
      trace: 'gpx',
      title: 'Boucle',
      guessed: false,
      start: Date.parse('2026-12-01T08:00:00Z'),
      end: Date.parse('2026-12-01T08:20:00Z'),
    });
    expect(i.uid).toMatch(/^[0-9a-f]{64}$/);
    expect(i.minutes).toBe(20);
    expect(i.distanceKm).toBeGreaterThan(2);
    expect(i.ascent).toBe(30);
  });

  it('falls back to the file date when the trace has no time', async () => {
    const i = await readTraceFile('b.gpx', NO_TIME, 1_700_000_000_000);
    expect(i).toMatchObject({ guessed: true, start: 1_700_000_000_000, end: null, minutes: null, ascent: null });
  });

  it('refuses what is not a trace', async () => {
    await expect(readTraceFile('c.txt', enc('hello'), 0)).rejects.toThrow('track:unsupported');
  });

  it('guesses which field takes each value, by name', () => {
    expect(
      matchTraceFields([
        { id: 'a', name: 'Distance', unit: 'km' },
        { id: 'b', name: 'Durée', unit: 'min' },
        { id: 'c', name: 'Dénivelé', unit: 'm' },
      ]),
    ).toEqual({ distance: { id: 'a', factor: 1 }, duration: { id: 'b', factor: 1 }, ascent: { id: 'c', factor: 1 } });
    expect(matchTraceFields([{ id: 'x', name: 'Humeur', unit: null }])).toEqual({
      distance: null,
      duration: null,
      ascent: null,
    });
  });

  it('converts to the unit of the field, and leaves a field in an unknown unit alone', () => {
    const m = matchTraceFields([
      { id: 'a', name: 'Distance', unit: 'm' },
      { id: 'b', name: 'Durée', unit: 'h' },
      { id: 'c', name: 'Dénivelé', unit: 'furlong' },
    ]);
    expect(m.distance).toEqual({ id: 'a', factor: 1000 });
    expect(m.duration?.factor).toBeCloseTo(1 / 60);
    expect(m.ascent).toBeNull();
    // The code that the unit picker writes, and a unit that is no distance.
    const miles = matchTraceFields([{ id: 'a', name: 'Distance', unit: '[mi_i]' }]);
    expect(miles.distance?.factor).toBeCloseTo(0.621371);
    expect(matchTraceFields([{ id: 'a', name: 'Distance', unit: '[lb_av]' }]).distance).toBeNull();
  });

  it('does not match a name that merely contains a hint', () => {
    expect(
      matchTraceFields([
        { id: 'a', name: 'Admin', unit: null },
        { id: 'b', name: 'Salt', unit: null },
        { id: 'c', name: 'Sometimes', unit: null },
      ]),
    ).toEqual({ distance: null, duration: null, ascent: null });
  });

  it('reads a TCX file', async () => {
    const tcx = enc(
      `<TrainingCenterDatabase><Activities><Activity><Lap><Track><Trackpoint><Time>2026-12-01T08:00:00Z</Time><Position><LatitudeDegrees>48</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint><Trackpoint><Time>2026-12-01T08:10:00Z</Time><Position><LatitudeDegrees>48.01</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position></Trackpoint></Track></Lap></Activity></Activities></TrainingCenterDatabase>`,
    );
    expect(await readTraceFile('a.tcx', tcx, 0)).toMatchObject({ trace: 'tcx', minutes: 10, ascent: null });
  });

  it('derives a stable id from the tile and the file', async () => {
    expect(await traceEventId('t1', 'abc')).toBe(await traceEventId('t1', 'abc'));
    expect(await traceEventId('t1', 'abc')).not.toBe(await traceEventId('t2', 'abc'));
  });

  it('turns files into items, keeping only the values that have a field', async () => {
    const i = await readTraceFile('a.gpx', GPX, 0);
    const [it] = await traceItems(
      't1',
      [i],
      { distance: { id: 'f1', factor: 1 }, duration: null, ascent: { id: 'f3', factor: 1 } },
      true,
    );
    expect(it.measures).toEqual({ f1: expect.any(Number), f3: 30 });
    expect(it.end).toBe('2026-12-01T08:20:00.000Z');
    const [plain] = await traceItems('t1', [i], { distance: null, duration: null, ascent: null }, false);
    expect(plain.measures).toBeNull();
    expect(plain.end).toBeNull();
  });
});

describe('Store.importTraces', () => {
  async function setup() {
    const sql = await memorySql();
    const store = new Store(sql);
    const tile = store.saveTile({ ...base, name: 'Course' }, [{ name: 'Distance', unit: 'km' }]);
    const field = store.listFields(tile.id)[0].id;
    const items = await traceItems(
      tile.id,
      [await readTraceFile('a.gpx', GPX, 0)],
      { distance: { id: field, factor: 1 }, duration: null, ascent: null },
      false,
    );
    return { store, tile, items, field, sql };
  }

  it('adds an entry per file, with its origin, and a second import changes nothing', async () => {
    const { store, tile, items } = await setup();
    expect(store.importTraces(tile.id, items).map((r) => r.status)).toEqual(['added']);
    const [e] = store.listEvents(tile.id);
    expect(e.occurred_at).toBe('2026-12-01T08:00:00.000Z');
    expect(readTraceSource(e.source)).toMatchObject({ trace: 'gpx' });
    expect(originOf(e, (k) => k).key).toBe('trace');
    expect(store.importTraces(tile.id, items).map((r) => r.status)).toEqual(['unchanged']);
    expect(store.listEvents(tile.id)).toHaveLength(1);
  });

  it('writes nothing on a dry run, and updates an entry the file now reads differently', async () => {
    const { store, tile, items } = await setup();
    expect(store.importTraces(tile.id, items, true)[0].status).toBe('added');
    expect(store.listEvents(tile.id)).toHaveLength(0);
    store.importTraces(tile.id, items);
    expect(store.importTraces(tile.id, [{ ...items[0], hash: 'other', measures: null }])[0].status).toBe('updated');
  });

  it('leaves alone an entry in the trash, or erased for good', async () => {
    const { store, tile, items } = await setup();
    store.importTraces(tile.id, items);
    store.deleteEvent(items[0].id);
    expect(store.importTraces(tile.id, items)[0].status).toBe('skipped');
    expect(store.listEvents(tile.id)).toHaveLength(0);
  });

  it('does not bring back an entry erased for good', async () => {
    const { store, tile, items, sql } = await setup();
    sql.run('INSERT INTO purge (id, tbl, updated_at, device_id) VALUES (?, ?, ?, ?)', [
      items[0].id,
      'event',
      '1795600000000-0000-dev1',
      'dev1',
    ]);
    expect(store.importTraces(tile.id, items)[0].status).toBe('skipped');
    expect(store.listEvents(tile.id)).toHaveLength(0);
  });

  it('refuses an unknown tile', async () => {
    const { store, items } = await setup();
    expect(() => store.importTraces('nope', items)).toThrow();
  });
});
