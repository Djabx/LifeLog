import { describe, expect, it } from 'vitest';
import { IMPORTERS } from './common';
import { Store, readJsonExport, readSqliteExport } from './store';
import { SqliteSql } from './sql';
import { tagsOf } from '../domain/tags';
import { memorySql, sqlite3 } from '../../test/sqlite';
import { addImported } from '../../test/imported';

async function newStore() {
  return new Store(await memorySql());
}

describe('Store', () => {
  it('runs the import of a connector by its id, and refuses an unknown one', async () => {
    const s = await newStore();
    expect(() => s.importFrom('nope')).toThrow(/no importer/);
  });

  it('has an importer that is a function for every connector that brings one', () => {
    expect(Object.keys(IMPORTERS).length).toBeGreaterThanOrEqual(2);
    for (const [id, run] of Object.entries(IMPORTERS)) expect(typeof run, id).toBe('function');
    // Apple Health is read by the server only.
    expect(IMPORTERS.health).toBeUndefined();
  });

  it('gives each tile one tag per source feeding it, next to its own tags', async () => {
    const s = await newStore();
    const tile = (name: string, grp?: string) =>
      s.saveTile(
        {
          name,
          icon: null,
          color: null,
          polarity: 'neutral',
          display_mode: 'frequency',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
          grp,
        },
        [],
      );
    const [both, mine, hand] = [tile('Tension'), tile('Pas', 'Sport'), tile('Eau')];
    addImported(s, both.id, { health: 'bp', uid: 'u1', h: 'h' }, '2026-01-02T10:00:00Z');
    addImported(s, both.id, { trace: 'gpx', uid: 'strava:1', from: 'strava', h: '' }, '2026-01-01T10:00:00Z');
    addImported(s, mine.id, { health: 'steps', uid: 'u2', h: 'h' }, '2026-01-02T10:00:00Z');
    const tags = { health: 'Apple Health', strava: 'Strava', lichess: 'Lichess' };
    expect(s.tagSources(tags)).toBe(2);
    expect(tagsOf(s.getTile(both.id)!)).toEqual(['Apple Health', 'Strava']);
    expect(tagsOf(s.getTile(mine.id)!)).toEqual(['Sport', 'Apple Health']);
    expect(tagsOf(s.getTile(hand.id)!)).toEqual([]);
    expect(s.tagSources(tags)).toBe(0);
  });

  it('reads Lichess games through the importer of the connector, adding only', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        ...{
          name: 'Games',
          icon: null,
          color: null,
          polarity: 'neutral' as const,
          display_mode: 'frequency' as const,
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
      },
      [],
    );
    const it = {
      id: 'l1',
      lichess: 'game',
      uid: 'g1',
      user: 'me',
      start: '2026-12-01T10:00:00Z',
      tz_offset: 0,
      measures: null,
      note: null,
    };
    expect(s.importFrom('lichess', t.id, [it])).toEqual({ added: 1, unchanged: 0, skipped: 0 });
    expect(s.importFrom('lichess', t.id, [it])).toEqual({ added: 0, unchanged: 1, skipped: 0 });
  });

  it('crée une tuile avec des mesures et des événements', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Course',
        icon: '🏃',
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: 'min',
        goal_count: 3,
        goal_period: 'week',
      },
      [
        { name: 'Distance', unit: 'km' },
        { name: 'Durée', unit: 'min' },
      ],
    );
    const fields = s.listFields(t.id);
    expect(fields.map((f) => f.name)).toEqual(['Distance', 'Durée']);
    s.saveEvent({ tile_id: t.id, measures: { [fields[0].id]: 5.2, [fields[1].id]: 31 } });
    const [e] = s.listEvents(t.id);
    expect(e.measures).toEqual({ [fields[0].id]: 5.2, [fields[1].id]: 31 });
    expect(s.listTiles()[0].goal_count).toBe(3);
  });

  it('lists every event page by page, without the sync stamps, skipping deleted ones', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Pas',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [{ name: 'n', unit: null }],
    );
    const f = s.listFields(t.id)[0];
    const ids = [1, 2, 3, 4, 5].map((n) => s.saveEvent({ tile_id: t.id, measures: { [f.id]: n } }).id);
    s.deleteEvent(ids[1]);
    const seen: number[] = [];
    let cursor: number | null = 0;
    let pages = 0;
    while (cursor !== null) {
      const page: { events: ReturnType<typeof s.listAllEvents>; next: number | null } = s.listEventsPage(cursor, 2);
      pages++;
      for (const e of page.events) {
        seen.push(e.measures![f.id]);
        expect(e).not.toHaveProperty('updated_at');
        expect(e).not.toHaveProperty('rid');
        expect(e.created_at).toBeTruthy();
      }
      cursor = page.next;
    }
    expect(seen).toEqual([1, 3, 4, 5]);
    expect(pages).toBe(3);
    expect(
      s
        .listAllEvents()
        .map((e) => e.measures![f.id])
        .sort(),
    ).toEqual([1, 3, 4, 5]);
  });

  it('summarises each tile for the home screen without keeping its entries', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Course',
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [{ name: 'km', unit: 'km' }],
    );
    const km = s.listFields(t.id)[0].id;
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T10:00:00Z', measures: { [km]: 5 }, note: 'old' });
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-02T10:00:00Z', measures: { [km]: 7 } });
    s.saveEvent({ tile_id: t.id, occurred_at: '2999-01-01T10:00:00Z', note: 'to come' });
    const [v] = s.summaries(Date.parse('2026-06-01T00:00:00Z'));
    expect(v.tile.id).toBe(t.id);
    expect(v.events).toEqual([]);
    expect(v.stats.count).toBe(2);
    expect(v.stats.gaps).toEqual([]);
    expect(v.upcoming.map((e) => e.note)).toEqual(['to come']);
    expect(v.fields.map((f) => f.id)).toEqual([km]);
    expect(v.digest.firstAt).toBe(Date.parse('2026-01-01T10:00:00Z'));
  });

  it('sums up what each file import brought', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Run',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [],
    );
    const add = (source: object, at: string) => {
      const e = s.saveEvent({ tile_id: t.id, occurred_at: at });
      (s as unknown as { sql: { run(q: string, p: unknown[]): void } }).sql.run(
        'UPDATE event SET source = ?, created_at = ? WHERE id = ?',
        [JSON.stringify(source), at, e.id],
      );
    };
    add({ health: 'steps', uid: 'a' }, '2026-01-01T10:00:00Z');
    add({ health: 'steps', uid: 'b' }, '2026-01-03T10:00:00Z');
    add({ trace: 'gpx', uid: 'c' }, '2026-01-02T10:00:00Z');
    add({ trace: 'gpx', uid: 'strava:1', from: 'strava' }, '2026-01-04T10:00:00Z');
    add({ lichess: 'game', uid: 'x', user: 'u' }, '2026-01-05T10:00:00Z');
    add({ trace: 'gpx', uid: 'd', from: 'strava', also: ['health'] }, '2026-01-06T10:00:00Z');
    s.saveEvent({ tile_id: t.id });
    const by = Object.fromEntries(s.importSummary().map((r) => [r.kind, r]));
    expect(by.health).toMatchObject({ count: 3, last: '2026-01-06T10:00:00Z' });
    expect(by.trace).toMatchObject({ count: 1, last: '2026-01-02T10:00:00Z' });
    expect(by.strava).toMatchObject({ count: 2, last: '2026-01-06T10:00:00Z' });
    expect(Object.keys(by)).toHaveLength(3);
    expect(by.health.tiles).toEqual([t.id]);
  });

  it('names one sample entry per tile and origin', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Agenda',
        icon: null,
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [],
    );
    await s.importFrom('calendar', t.id, 'Spectacles', [
      { id: 'a', uid: 'a', start: '2026-01-01T10:00:00Z', end: null, tz_offset: 0, note: '', cancelled: false },
      { id: 'b', uid: 'b', start: '2026-01-02T10:00:00Z', end: null, tz_offset: 0, note: '', cancelled: false },
    ]);
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-03T10:00:00Z' });
    const samples = s.originSamples();
    expect(samples).toHaveLength(1);
    expect(samples[0].tile_id).toBe(t.id);
    expect(JSON.parse(samples[0].source).cal).toBe('Spectacles');
  });

  it('supprime logiquement, et propage la suppression par la fusion', async () => {
    const a = await newStore();
    const b = await newStore();
    const t = a.saveTile({
      name: 'Cigarette',
      icon: '🚬',
      color: null,
      polarity: 'bad',
      display_mode: 'abstinence',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    const e = a.saveEvent({ tile_id: t.id });
    b.merge(a.snapshot());
    expect(b.listEvents(t.id)).toHaveLength(1);
    a.deleteEvent(e.id);
    b.merge(a.changesSince(''));
    expect(b.listEvents(t.id)).toHaveLength(0);
  });

  it('fusion idempotente et commutative, le plus récent gagne', async () => {
    const a = await newStore();
    const b = await newStore();
    const t = a.saveTile({
      name: 'Eau',
      icon: null,
      color: null,
      polarity: 'good',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    b.merge(a.snapshot());
    a.saveTile({ ...t, name: 'Eau (A)' });
    await new Promise((r) => setTimeout(r, 5)); // otherwise same millisecond: tie broken by device
    b.saveTile({ ...t, name: 'Eau (B)' }); // newer
    const sa = a.snapshot();
    const sb = b.snapshot();
    const first = a.merge(sb);
    b.merge(sa);
    expect(first.updated).toBe(1);
    expect(a.getTile(t.id)!.name).toBe('Eau (B)');
    expect(b.getTile(t.id)!.name).toBe('Eau (B)');
    const again = a.merge(sb);
    expect(again.inserted + again.updated).toBe(0);
  });

  it('gives the local changes page by page, never splitting one timestamp', async () => {
    const s = await newStore();
    const t = s.saveTile({
      name: 'Steps',
      icon: null,
      color: null,
      polarity: 'good',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    for (let i = 0; i < 5; i++) s.saveEvent({ tile_id: t.id });
    // Two rows that share a timestamp (as a merge can bring) travel together.
    const [e] = s.listEvents(t.id, { limit: 1 });
    const twin = {
      ...(s.getEvent(e.id) as unknown as Record<string, string | number | null>),
      id: 'twin',
      measures: null,
    };
    const last = s.maxHlc();
    s.merge({ event: [{ ...twin, updated_at: last + 'z' }] });
    s.merge({ source_look: [{ id: 'x', name: 'X', icon: null, updated_at: last + 'z', device_id: 'd' }] });
    const seen: string[] = [];
    let hlc = '';
    let pages = 0;
    for (;;) {
      const p = s.changesPage(hlc, 2);
      pages++;
      for (const t of ['tile', 'tile_field', 'event', 'purge', 'attachment', 'source_look'] as const)
        for (const r of p.changes[t] ?? []) seen.push(String(r.id));
      expect(p.upTo > hlc).toBe(true);
      hlc = p.upTo;
      if (!p.more) break;
    }
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(8);
    expect(s.changesPage(hlc, 2)).toMatchObject({ upTo: hlc, more: false });
  });

  describe('columns a writer does not know (ADR 0001)', () => {
    const water = {
      name: 'Water',
      icon: null,
      color: null,
      polarity: 'good' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };

    it('keeps a column an older writer leaves out, and clears one sent as null', async () => {
      const a = await newStore();
      const t = a.saveTile(water);
      a.setPinned([t.id], true);
      const b = await newStore();
      b.merge(a.snapshot());
      // An older app renames it: its row has no `pinned`.
      const { pinned: _p, ...old } = { ...b.getTile(t.id)!, name: 'Water (old)', updated_at: '9999999999999-0000-old' };
      a.merge({ tile: [old as never] });
      expect(a.getTile(t.id)).toMatchObject({ name: 'Water (old)', pinned: 1 });
      a.merge({ tile: [{ ...old, pinned: null, updated_at: '9999999999999-0001-old' } as never] });
      expect(a.getTile(t.id)!.pinned).toBeNull();
    });

    it('records the columns it adds to an older database, then fills them from the next sync', async () => {
      const sql = await memorySql();
      const first = new Store(sql);
      const t = first.saveTile(water);
      expect(first.refill()).toEqual([]);
      // The database of an older app: no `hide_log` yet.
      sql.exec('ALTER TABLE tile DROP COLUMN hide_log');
      const s = new Store(sql);
      expect(s.refill()).toEqual(['tile.hide_log']);
      const local = s.getTile(t.id)!;
      // The server holds the same row, with the value another device wrote.
      const server = { ...local, hide_log: 1, pinned: 1 };
      expect(s.merge({ tile: [server as never] }).updated).toBe(0);
      expect(s.getTile(t.id)!.hide_log).toBeNull();
      const sum = s.merge({ tile: [server as never] }, { fill: s.refill() });
      expect(sum.updated).toBe(1);
      // Only the columns being refilled, never the others.
      expect(s.getTile(t.id)).toMatchObject({ hide_log: 1, pinned: null });
      // A local value is never replaced by the refill.
      s.merge({ tile: [{ ...server, hide_log: 0 } as never] }, { fill: ['tile.hide_log'] });
      expect(s.getTile(t.id)!.hide_log).toBe(1);
      s.setRefill([]);
      expect(new Store(sql).refill()).toEqual([]);
    });
  });

  it('exporte et réimporte un fichier SQLite et du JSON', async () => {
    const a = await newStore();
    const t = a.saveTile(
      {
        name: 'Tension',
        icon: '🩺',
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [
        { name: 'Systolique', unit: 'mm[Hg]' },
        { name: 'Diastolique', unit: 'mm[Hg]' },
      ],
    );
    const [sys, dia] = a.listFields(t.id);
    a.saveEvent({ tile_id: t.id, measures: { [sys.id]: 12.5, [dia.id]: 8 }, note: 'matin' });

    const file = await memorySql();
    a.writeExport(file);
    const bytes = file.serialize();
    expect(bytes.byteLength).toBeGreaterThan(0);

    const b = await newStore();
    const read = readSqliteExport(SqliteSql.fromBytes(await sqlite3(), bytes));
    const sum = b.merge(read);
    expect(sum.inserted).toBe(4);
    expect(b.listEvents(t.id)[0].note).toBe('matin');

    const c = await newStore();
    c.merge(readJsonExport(JSON.parse(JSON.stringify(a.exportJson()))));
    expect(c.listEvents(t.id)[0].measures).toEqual({ [sys.id]: 12.5, [dia.id]: 8 });
  });

  it('still reads the files of version 1 (counters were called trackers)', async () => {
    const stamp = { created_at: 'x', updated_at: 'x', deleted_at: null, device_id: 'd' };
    const json = readJsonExport({
      format: 'lifelog',
      schema_version: 1,
      trackers: [{ id: 't', name: 'Run', tile: 'wide', ...stamp }],
      tracker_fields: [{ id: 'f', tracker_id: 't', name: 'D', ...stamp }],
      events: [{ id: 'e', tracker_id: 't', occurred_at: '2026-01-01T00:00:00Z', measures: null, ...stamp }],
    });
    expect(json.tile[0]).toMatchObject({ id: 't', size: 'wide' });
    expect(json.tile_field[0].tile_id).toBe('t');
    expect(json.event[0].tile_id).toBe('t');

    const old = await memorySql();
    old.exec(`CREATE TABLE tracker (id TEXT, name TEXT, tile TEXT);
      CREATE TABLE tracker_field (id TEXT, tracker_id TEXT, name TEXT);
      CREATE TABLE event (id TEXT, tracker_id TEXT, occurred_at TEXT);
      CREATE VIEW v_event AS SELECT id FROM event;
      INSERT INTO tracker VALUES ('t', 'Run', 'wide');
      INSERT INTO tracker_field VALUES ('f', 't', 'D');
      INSERT INTO event VALUES ('e', 't', '2026-01-01T00:00:00Z');`);
    const read = readSqliteExport(SqliteSql.fromBytes(await sqlite3(), old.serialize()));
    expect(read.tile[0]).toMatchObject({ id: 't', size: 'wide' });
    expect(read.tile_field[0].tile_id).toBe('t');
    expect(read.event[0].tile_id).toBe('t');
  });

  it('lifts an erasure, and erases again', async () => {
    const stamp = { created_at: 'x', device_id: 'd', deleted_at: null };
    const tile = (at: string) => ({
      id: 't',
      name: 'Run',
      polarity: 'good',
      display_mode: 'frequency',
      updated_at: at,
      ...stamp,
    });
    const event = (at: string) => ({ id: 'e', tile_id: 't', occurred_at: 'x', tz_offset: 0, updated_at: at, ...stamp });
    const a = await newStore();
    a.merge({ tile: [tile('1000-0000-d')], event: [event('1000-0000-d')] });
    a.purgeTile('t'); // not in the trash: nothing happens
    a.deleteTile('t');
    a.purgeTile('t');
    expect(a.listTiles({ includeArchived: true })).toHaveLength(0);

    // The file is refused, and says what it would bring back.
    const file = { tile: [tile('2000-0000-d')], event: [event('2000-0000-d')] };
    const refused = a.merge(file);
    expect(refused.inserted).toBe(0);
    const groups = a.erasedIn(file);
    expect(groups).toEqual([{ tile_id: 't', name: 'Run', events: 1, ids: ['t'] }]);

    // Lifted: the file goes in, and the lift travels to another device as one newer purge row.
    const b = await newStore();
    b.merge(a.changesSince(''));
    expect(a.liftErasures(['t', 'nope'])).toBe(1);
    expect(a.merge(file).inserted).toBe(2);
    const lift = a.changesSince('');
    expect(lift.purge).toHaveLength(1);
    expect(lift.purge![0].lifted).toBe(1);
    b.merge(lift);
    expect(b.isErased('t')).toBe(false);
    expect(b.listTiles({ includeArchived: true })).toHaveLength(1);

    // Erased again: the same row, erased once more, everywhere.
    a.deleteTile('t');
    a.purgeTile('t');
    expect(a.isErased('t')).toBe(true);
    expect(a.sql.all('SELECT * FROM purge')).toHaveLength(1);
    b.merge(a.changesSince(''));
    expect(b.isErased('t')).toBe(true);
    expect(b.listTiles({ includeArchived: true })).toHaveLength(0);
    // An older lift does not undo it.
    b.merge({ purge: [{ id: 't', tbl: 'tile', updated_at: '1-0000-d', device_id: 'd', lifted: 1 }] });
    expect(b.isErased('t')).toBe(true);
  });

  it('names the tile of an event that was erased alone', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Run',
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [],
    );
    const e = s.saveEvent({ tile_id: t.id });
    const file = s.changesSince('');
    s.deleteEvent(e.id);
    s.purgeEvent(e.id);
    expect(s.erasedIn({ event: file.event })).toEqual([{ tile_id: t.id, name: 'Run', events: 1, ids: [e.id] }]);
  });

  it('adds the lifted column to a purge table made before it', async () => {
    const sql = await memorySql();
    sql.exec(`CREATE TABLE purge (id TEXT PRIMARY KEY, tbl TEXT NOT NULL CHECK (tbl IN ('tile','tile_field','event','attachment')), updated_at TEXT NOT NULL, device_id TEXT NOT NULL);
      INSERT INTO purge VALUES ('p', 'event', 'x', 'd')`);
    const s = new Store(sql);
    expect(s.isErased('p')).toBe(true);
  });

  it('says why rows were skipped', async () => {
    const s = await newStore();
    const stamp = { created_at: 'x', updated_at: 'x', deleted_at: null, device_id: 'd' };
    const sum = s.merge({
      tile: [{ id: 't', name: 'Run', polarity: 'nope', display_mode: 'frequency', ...stamp }],
      event: [{ id: 'e', tile_id: 'missing', occurred_at: 'x', tz_offset: 0, ...stamp }, { name: 'no id' }],
    });
    expect(Object.keys(sum.reasons!).join('|')).toMatch(/tile: .*CHECK/);
    expect(sum.reasons!['event: invalid row']).toBe(1);
    expect(Object.values(sum.reasons!).reduce((a, b) => a + b, 0)).toBe(sum.ignored);
  });

  it('reads a file from a build that wrote tiles but still said version 1', () => {
    const stamp = { created_at: 'x', updated_at: 'x', deleted_at: null, device_id: 'd' };
    const json = readJsonExport({
      format: 'lifelog',
      schema_version: 1,
      tiles: [{ id: 't', name: 'Run', size: 'wide', ...stamp }],
      tile_fields: [{ id: 'f', tile_id: 't', name: 'D', ...stamp }],
      events: [{ id: 'e', tile_id: 't', occurred_at: '2026-01-01T00:00:00Z', measures: null, ...stamp }],
    });
    expect(json.tile[0]).toMatchObject({ id: 't', size: 'wide' });
    expect(json.tile_field[0].tile_id).toBe('t');
    expect(json.event[0].tile_id).toBe('t');
  });

  it('renames the tables of a database made before tiles, keeping everything', async () => {
    const sql = await memorySql();
    const a = new Store(sql);
    const t = a.saveTile(
      {
        name: 'Run',
        icon: '🏃',
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
        size: 'wide',
      },
      [{ name: 'D', unit: 'km' }],
    );
    const e = a.saveEvent({ tile_id: t.id, note: 'kept' });
    const gone = a.saveEvent({ tile_id: t.id });
    a.deleteEvent(gone.id);
    a.purgeEvent(gone.id);
    // Turn it back into what an older version wrote.
    sql.exec(`DROP INDEX event_by_tile_time; DROP INDEX field_by_tile;
      ALTER TABLE tile RENAME COLUMN size TO tile; ALTER TABLE tile RENAME TO tracker;
      ALTER TABLE tile_field RENAME COLUMN tile_id TO tracker_id; ALTER TABLE tile_field RENAME TO tracker_field;
      ALTER TABLE event RENAME COLUMN tile_id TO tracker_id;
      ALTER TABLE purge RENAME TO purge_new;
      CREATE TABLE purge (id TEXT PRIMARY KEY, tbl TEXT NOT NULL CHECK (tbl IN ('tracker','tracker_field','event','attachment')), updated_at TEXT NOT NULL, device_id TEXT NOT NULL);
      INSERT INTO purge SELECT id, tbl, updated_at, device_id FROM purge_new; DROP TABLE purge_new;
      CREATE INDEX event_by_tracker_time ON event(tracker_id, occurred_at);`);
    const b = new Store(sql);
    expect(b.getTile(t.id)?.size).toBe('wide');
    expect(b.listFields(t.id)).toHaveLength(1);
    expect(b.listEvents(t.id).map((x) => x.id)).toEqual([e.id]);
    expect(b.listEvents(t.id)[0].note).toBe('kept');
    // The erased event stays erased.
    expect(b.changesSince('').purge?.map((p) => p.id)).toContain(gone.id);
  });

  it('ignore les lignes invalides', async () => {
    const s = await newStore();
    const sum = s.merge({
      tile: [
        {
          id: 'x',
          name: 'Bad',
          polarity: 'weird',
          display_mode: 'frequency',
          created_at: 'x',
          updated_at: '1',
          device_id: 'd',
        },
      ],
    });
    expect(sum.ignored).toBe(1);
  });

  it('supprime ou garde les champs de mesure à la modification', async () => {
    const s = await newStore();
    const t = s.saveTile(
      {
        name: 'Run',
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [
        { name: 'A', unit: null },
        { name: 'B', unit: null },
      ],
    );
    const [fa] = s.listFields(t.id);
    s.saveTile({ ...t }, [{ id: fa.id, name: 'A2', unit: 'km' }]);
    const fields = s.listFields(t.id);
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ id: fa.id, name: 'A2', unit: 'km' });
  });

  it("restaure une tuile supprimée, même après réimport d'un export plus ancien", async () => {
    const a = await newStore();
    const t = a.saveTile({
      name: 'Cigarette',
      icon: '🚬',
      color: null,
      polarity: 'bad',
      display_mode: 'abstinence',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    const kept = a.saveEvent({ tile_id: t.id });
    const removedBefore = a.saveEvent({ tile_id: t.id });
    a.deleteEvent(removedBefore.id);
    const backup = a.snapshot();

    await new Promise((r) => setTimeout(r, 5));
    a.deleteTile(t.id);
    const b = await newStore();
    b.merge(a.snapshot()); // other device: sees the deletion
    expect(b.getTile(t.id)).toBeNull();
    const sum = a.merge(backup);
    expect(sum.stillDeleted).toBe(1);
    expect(a.getTile(t.id)).toBeNull();
    expect(a.listDeletedTiles().map((d) => [d.id, d.event_count])).toEqual([[t.id, 1]]);

    a.restoreTile(t.id);
    expect(a.getTile(t.id)?.name).toBe('Cigarette');
    expect(a.listEvents(t.id).map((e) => e.id)).toEqual([kept.id]); // the event deleted earlier stays deleted
    expect(a.listDeletedTiles()).toHaveLength(0);

    // The restore wins the merge on the device that had seen the deletion.
    b.merge(a.snapshot());
    expect(b.listEvents(t.id)).toHaveLength(1);
    expect(b.getTile(t.id)?.name).toBe('Cigarette');
  });

  it('supprime définitivement depuis la corbeille : plus rien en base, ici comme ailleurs', async () => {
    const sqlA = await memorySql();
    const sqlB = await memorySql();
    const a = new Store(sqlA);
    const b = new Store(sqlB);
    const t = a.saveTile(
      {
        name: 'Tension',
        icon: '🩺',
        color: null,
        polarity: 'neutral',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [{ name: 'Systole', unit: 'mm[Hg]' }],
    );
    const [f] = a.listFields(t.id);
    a.saveEvent({ tile_id: t.id, measures: { [f.id]: 12 }, note: 'secret' });
    b.merge(a.snapshot());
    const stale = b.changesSince('');
    a.deleteTile(t.id);
    expect(a.listDeletedTiles()).toHaveLength(1);
    a.purgeTile(t.id);
    expect(a.listDeletedTiles()).toHaveLength(0);
    a.restoreTile(t.id);
    expect(a.listTiles()).toHaveLength(0);
    b.merge(a.changesSince(''));
    const count = (sql: typeof sqlA, table: string) =>
      sql.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
    for (const sql of [sqlA, sqlB]) {
      for (const table of ['tile', 'tile_field', 'event']) expect(count(sql, table)).toBe(0);
      expect(sql.all('SELECT * FROM purge')).toEqual([expect.objectContaining({ id: t.id, tbl: 'tile' })]);
    }
    // A late device sends back the old rows: they do not come back.
    const sum = a.merge(stale);
    expect(sum.inserted + sum.updated).toBe(0);
    expect(count(sqlA, 'event')).toBe(0);
    // The export contains only data and settings.
    expect(a.snapshot()).toEqual({ tile: [], tile_field: [], event: [], source_look: [], tag_order: [] });
  });

  it('met les événements supprimés à la corbeille, restaurables ou effaçables', async () => {
    const sqlA = await memorySql();
    const a = new Store(sqlA);
    const b = await newStore();
    const t = a.saveTile({
      name: 'Cigarette',
      icon: '🚬',
      color: null,
      polarity: 'bad',
      display_mode: 'abstinence',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    const e1 = a.saveEvent({ tile_id: t.id });
    const e2 = a.saveEvent({ tile_id: t.id });
    a.deleteEvent(e1.id);
    a.deleteEvent(e2.id);
    expect(a.listDeletedEvents().map((e) => [e.id, e.tile_name])).toEqual([
      [e2.id, 'Cigarette'],
      [e1.id, 'Cigarette'],
    ]);
    a.restoreEvent(e1.id);
    expect(a.listEvents(t.id).map((e) => e.id)).toEqual([e1.id]);
    b.merge(a.changesSince(''));
    expect(b.listDeletedEvents()).toHaveLength(1);
    a.purgeEvent(e2.id);
    a.purgeEvent(e1.id); // not in the trash: ignored
    expect(sqlA.all('SELECT id FROM event')).toEqual([{ id: e1.id }]);
    b.merge(a.changesSince(''));
    expect(b.listDeletedEvents()).toHaveLength(0);
    expect(b.listEvents(t.id)).toHaveLength(1);
  });

  it('efface pour de bon les anciennes tuiles vidées (∅)', async () => {
    const sql = await memorySql();
    const s = new Store(sql);
    const t = s.saveTile({
      name: 'Vieux',
      icon: null,
      color: null,
      polarity: 'good',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    s.saveEvent({ tile_id: t.id });
    sql.run("UPDATE tile SET name = '∅', deleted_at = ?", [new Date().toISOString()]);
    expect(s.purgeExpiredTrash()).toBe(1);
    expect(sql.all('SELECT id FROM tile')).toEqual([]);
    expect(sql.all('SELECT id FROM event')).toEqual([]);
  });

  it("vide toute la corbeille d'un coup, partout", async () => {
    const sqlA = await memorySql();
    const a = new Store(sqlA);
    const sqlB = await memorySql();
    const b = new Store(sqlB);
    const mk = (name: string, fields: { name: string; unit: string }[] = []) =>
      a.saveTile(
        {
          name,
          icon: null,
          color: null,
          polarity: 'good',
          display_mode: 'frequency',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
        fields,
      );
    const gone = mk('Parti', [{ name: 'Poids', unit: 'kg' }]);
    a.saveEvent({ tile_id: gone.id, note: 'secret' });
    const kept = mk('Gardé', [
      { name: 'Distance', unit: 'km' },
      { name: 'Durée', unit: 'min' },
    ]);
    const live = a.saveEvent({ tile_id: kept.id });
    a.deleteEvent(a.saveEvent({ tile_id: kept.id, note: 'oups' }).id);
    const [dist] = a.listFields(kept.id);
    a.saveTile({ ...a.getTile(kept.id)! }, [{ id: dist.id, name: dist.name, unit: dist.unit }]);
    a.deleteTile(gone.id);
    b.merge(a.changesSince(''));
    expect(sqlB.all('SELECT id FROM event WHERE deleted_at IS NOT NULL')).toHaveLength(2);

    expect(a.emptyTrash()).toBe(3);
    b.merge(a.changesSince(''));
    for (const sql of [sqlA, sqlB]) {
      expect(sql.all('SELECT id FROM tile')).toEqual([{ id: kept.id }]);
      expect(sql.all('SELECT id FROM event')).toEqual([{ id: live.id }]);
      expect(sql.all('SELECT id FROM tile_field')).toEqual([{ id: dist.id }]);
    }
    expect(a.listDeletedTiles()).toHaveLength(0);
    expect(b.listDeletedEvents()).toHaveLength(0);
    expect(a.emptyTrash()).toBe(0);
  });

  it("vide la corbeille d'une seule tuile", async () => {
    const sql = await memorySql();
    const s = new Store(sql);
    const mk = (name: string) =>
      s.saveTile({
        name,
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      });
    const a = mk('A');
    const b = mk('B');
    const live = s.saveEvent({ tile_id: a.id });
    s.deleteEvent(s.saveEvent({ tile_id: a.id }).id);
    s.deleteEvent(s.saveEvent({ tile_id: a.id }).id);
    const other = s.saveEvent({ tile_id: b.id });
    s.deleteEvent(other.id);
    expect(s.emptyTrash(a.id)).toBe(2);
    expect(sql.all('SELECT id FROM event ORDER BY id')).toEqual(
      [{ id: live.id }, { id: other.id }].sort((x, y) => x.id.localeCompare(y.id)),
    );
    expect(s.listDeletedEvents().map((e) => e.id)).toEqual([other.id]);
  });

  it('vide la corbeille après 30 jours', async () => {
    const s = await newStore();
    const mk = (name: string) =>
      s.saveTile({
        name,
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      });
    const old = mk('Ancien');
    const recent = mk('Récent');
    const kept = mk('Gardé');
    s.deleteEvent(s.saveEvent({ tile_id: kept.id }).id);
    s.deleteTile(old.id);
    s.deleteTile(recent.id);
    const in31days = Date.now() + 31 * 86_400_000;
    expect(s.purgeExpiredTrash(30, Date.now() + 10 * 86_400_000)).toBe(0);
    expect(s.purgeExpiredTrash(30, in31days)).toBe(3);
    expect(s.listDeletedEvents()).toHaveLength(0);
    expect(s.listTiles()).toHaveLength(1);
    expect(s.listDeletedTiles()).toHaveLength(0);
    expect(s.purgeExpiredTrash(30, in31days)).toBe(0);
  });

  it('ajoute la colonne des trophées à une base existante et la synchronise', async () => {
    const sql = await memorySql();
    sql.exec(`CREATE TABLE tile (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, color TEXT, polarity TEXT NOT NULL,
      display_mode TEXT NOT NULL, goal_kind TEXT, goal_count INTEGER, goal_period TEXT, sort_order REAL NOT NULL DEFAULT 0,
      archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, device_id TEXT NOT NULL)`);
    const a = new Store(sql);
    const t = a.saveTile({
      name: 'Tension',
      icon: null,
      color: null,
      polarity: 'neutral',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
      achievements: 1,
    });
    expect(a.getTile(t.id)!.achievements).toBe(1);
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.achievements).toBe(1);
    a.saveTile({
      id: t.id,
      name: 'Tension',
      icon: null,
      color: null,
      polarity: 'neutral',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    expect(a.getTile(t.id)!.achievements).toBe(1);
    // The tile size arrives the same way on an old database.
    expect(a.getTile(t.id)!.size).toBeNull();
  });

  it('enregistre et synchronise la taille de la tuile, et ignore une valeur inconnue', async () => {
    const a = await newStore();
    const input = {
      name: 'Poids',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile({ ...input, size: 'small' });
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.size).toBe('small');
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.size).toBe('small');
    const snap = a.snapshot();
    snap.tile[0].size = 'géante';
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.size).toBeNull();
  });

  it('enregistre et synchronise le compte à rebours du prochain prévu', async () => {
    const a = await newStore();
    const input = {
      name: 'Concert',
      icon: null,
      color: null,
      polarity: 'good' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile({ ...input, show_next: 1 });
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.show_next).toBe(1);
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.show_next).toBe(1);
    a.saveTile({ ...input, id: t.id, show_next: null });
    expect(a.getTile(t.id)!.show_next).toBeNull();
  });

  it('keeps or drops typing by hand, and syncs it', async () => {
    const a = await newStore();
    const input = {
      name: 'Commits',
      icon: null,
      color: null,
      polarity: 'good' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile(input);
    expect(a.getTile(t.id)!.manual).toBeNull();
    a.setManual(t.id, false);
    expect(a.getTile(t.id)!.manual).toBe(0);
    const stamp = a.getTile(t.id)!.updated_at;
    a.setManual(t.id, false);
    expect(a.getTile(t.id)!.updated_at).toBe(stamp);
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.manual).toBe(0);
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.manual).toBe(0);
    a.saveTile({ ...input, id: t.id, manual: 1 });
    expect(a.getTile(t.id)!.manual).toBeNull();
    a.setManual(t.id, false);
    a.setManual(t.id, true);
    expect(a.getTile(t.id)!.manual).toBeNull();
    a.setManual('nope', true);
    const snap = a.snapshot();
    snap.tile[0].manual = 7;
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.manual).toBeNull();
  });

  it('keeps a tile group, trims it, and syncs it', async () => {
    const a = await newStore();
    const input = {
      name: 'Pas',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile(input);
    expect(a.getTile(t.id)!.grp).toBeNull();
    a.saveTile({ ...input, id: t.id, grp: '  Apple Health ' });
    expect(a.getTile(t.id)!.grp).toBe('Apple Health');
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.grp).toBe('Apple Health');
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.grp).toBe('Apple Health');
    a.saveTile({ ...input, id: t.id, grp: '   ' });
    expect(a.getTile(t.id)!.grp).toBeNull();
    const snap = a.snapshot();
    (snap.tile[0] as unknown as Record<string, unknown>).grp = 42;
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.grp).toBeNull();
  });

  it('adds and removes tags on several tiles at once and reports what changed', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile({ ...input, grp: 'Old' });
    const y = a.saveTile({ ...input, name: 'B' });
    const z = a.saveTile({ ...input, name: 'C', tagList: ['New', 'Old'] });
    const before = a.setTags([x.id, y.id, z.id, 'nope'], { add: [' New '], remove: ['old'] });
    expect(before).toEqual([
      { id: x.id, tags: ['Old'] },
      { id: y.id, tags: [] },
      { id: z.id, tags: ['New', 'Old'] },
    ]);
    expect([x, y, z].map((t) => tagsOf(a.getTile(t.id)!))).toEqual([['New'], ['New'], ['New']]);
    expect(a.getTile(z.id)!.grp).toBe('New');
    expect(a.setTags([x.id], { add: ['New'] })).toEqual([]);
    a.restoreTags(before);
    expect([x, y, z].map((t) => tagsOf(a.getTile(t.id)!))).toEqual([['Old'], [], ['New', 'Old']]);
    expect(a.getTile(y.id)!.tags).toBeNull();
  });

  it('keeps every tag when a tile is saved again with its own first tag as group', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile({ ...input, tagList: ['Sport', 'Santé'] });
    a.saveTile({ ...input, id: x.id, grp: 'Sport' });
    expect(tagsOf(a.getTile(x.id)!)).toEqual(['Sport', 'Santé']);
    a.saveTile({ ...x, name: 'A2' });
    expect(tagsOf(a.getTile(x.id)!)).toEqual(['Sport', 'Santé']);
    a.saveTile({ ...input, id: x.id, grp: 'Autre' });
    expect(tagsOf(a.getTile(x.id)!)).toEqual(['Autre']);
  });

  it('renames and deletes a tag everywhere, archived tiles included', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile({ ...input, tagList: ['Sport', 'Santé'] });
    const y = a.saveTile({ ...input, name: 'B', tagList: ['Santé'] });
    const z = a.saveTile({ ...input, name: 'C', tagList: ['Sport'] });
    a.setArchived(z.id, true);
    expect(a.renameTag('Sport', 'Course')).toBe(2);
    expect(tagsOf(a.getTile(x.id)!)).toEqual(['Course', 'Santé']);
    expect(tagsOf(a.getTile(z.id)!)).toEqual(['Course']);
    expect(a.renameTag('Santé', 'Course')).toBe(2);
    expect(tagsOf(a.getTile(x.id)!)).toEqual(['Course']);
    expect(a.renameTag('Course', '  ')).toBe(0);
    expect(a.deleteTag('course')).toBe(3);
    expect([x, y, z].map((t) => tagsOf(a.getTile(t.id)!))).toEqual([[], [], []]);
    expect(a.deleteTag('gone')).toBe(0);
  });

  const order = (s: Store) =>
    Object.fromEntries(
      s
        .tagRows()
        .filter((r) => !r.deleted)
        .map((r) => [r.id, r.position]),
    );

  it('creates, renames and deletes a tag that no tile holds, and syncs it', async () => {
    const a = await newStore();
    expect(a.createTag('  Vide ')).toBe(true);
    expect(a.createTag('vide')).toBe(false);
    expect(a.createTag('  ')).toBe(false);
    expect(a.tagRows()).toMatchObject([{ id: 'vide', name: 'Vide', deleted: 0 }]);
    a.renameTag('Vide', 'Rien');
    expect(
      a
        .tagRows()
        .filter((r) => !r.deleted)
        .map((r) => r.name),
    ).toEqual(['Rien']);
    const b = await newStore();
    b.merge(a.changesSince(''));
    expect(
      b
        .tagRows()
        .filter((r) => !r.deleted)
        .map((r) => r.id),
    ).toEqual(['rien']);
    a.deleteTag('Rien');
    expect(a.tagRows().filter((r) => !r.deleted)).toEqual([]);
    b.merge(a.changesSince(''));
    expect(b.tagRows().filter((r) => !r.deleted)).toEqual([]);
    expect(a.createTag('Rien')).toBe(true);
    expect(a.tagRows().filter((r) => !r.deleted)).toHaveLength(1);
  });

  it('keeps the order of the tags, carries it through a rename and syncs it by last writer', async () => {
    const a = await newStore();
    a.setTagOrder(['Sport', ' Santé ', '']);
    expect(order(a)).toEqual({ sport: 0, santé: 1 });
    a.setTagOrder(['Santé', 'Sport']);
    expect(order(a)).toEqual({ santé: 0, sport: 1 });
    const input = {
      name: 'A',
      icon: '🏃',
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    a.saveTile({ ...input, tagList: ['Sport'] });
    a.renameTag('Sport', 'Course');
    expect(order(a).course).toBe(1);

    const b = await newStore();
    const sent = a.changesSince('');
    expect(sent.tag_order).toHaveLength(3);
    expect(b.merge(sent).byTable.tag_order).toEqual({ inserted: 3, updated: 0, ignored: 0 });
    expect(order(b)).toEqual(order(a));
    expect(b.merge(sent).byTable.tag_order).toEqual({ inserted: 0, updated: 0, ignored: 3 });
    b.setTagOrder(['Course', 'Santé']);
    expect(a.merge(b.changesSince('')).byTable.tag_order).toMatchObject({ updated: 2 });
    expect(order(a)).toMatchObject({ course: 0, santé: 1 });
    // A row with no name or a negative place is refused.
    expect(
      b.merge({
        tile: [],
        tile_field: [],
        event: [],
        tag_order: [
          { id: '', position: 0, updated_at: 'z', device_id: 'd' },
          { id: 'x', position: -1, updated_at: 'z', device_id: 'd' },
        ],
      }).byTable.tag_order,
    ).toEqual({ inserted: 0, updated: 0, ignored: 2 });
  });

  it('reads the legacy group when tags are missing or an older client changed the group alone', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile({ ...input, tagList: ['Sport', 'Santé'] });
    const b = await newStore();
    b.merge(a.snapshot());
    const snap = a.snapshot();
    snap.tile[0].tags = null; // exported by an older version
    snap.tile[0].grp = 'Legacy';
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(tagsOf(b.getTile(x.id)!)).toEqual(['Legacy']);
    snap.tile[0].tags = 'not json';
    snap.tile[0].updated_at = 'zz' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(x.id)!.tags).toBeNull();
  });

  it('pins and unpins several tiles at once and reports what changed', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile({ ...input, pinned: 1 });
    const y = a.saveTile({ ...input, name: 'B' });
    expect(a.setPinned([x.id, y.id, 'nope'], true)).toEqual([y.id]);
    expect([x, y].map((t) => a.getTile(t.id)!.pinned)).toEqual([1, 1]);
    expect(a.setPinned([x.id, y.id], false)).toEqual([x.id, y.id]);
    expect(a.getTile(x.id)!.pinned).toBeNull();
    expect(a.setPinned([x.id], false)).toEqual([]);
  });

  it('archives, trashes and restores several tiles in one go', async () => {
    const a = await newStore();
    const input = {
      name: 'A',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const x = a.saveTile(input);
    const y = a.saveTile({ ...input, name: 'B' });
    a.saveEvent({ tile_id: x.id });
    a.setArchivedMany([x.id, y.id], true);
    expect(a.listTiles().map((t) => t.id)).toEqual([]);
    a.setArchivedMany([x.id, y.id], false);
    expect(a.listTiles()).toHaveLength(2);
    a.deleteTiles([x.id, y.id]);
    expect(a.listTiles()).toHaveLength(0);
    expect(a.listDeletedTiles()).toHaveLength(2);
    a.restoreTiles([x.id, y.id]);
    expect(a.listTiles()).toHaveLength(2);
    expect(a.listEvents(x.id)).toHaveLength(1);
  });

  it('keeps pinned tiles and syncs them', async () => {
    const a = await newStore();
    const input = {
      name: 'Pas',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile(input);
    expect(a.getTile(t.id)!.pinned).toBeNull();
    a.saveTile({ ...input, id: t.id, pinned: 1 });
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.pinned).toBe(1);
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.pinned).toBe(1);
    a.saveTile({ ...input, id: t.id, pinned: 0 });
    expect(a.getTile(t.id)!.pinned).toBeNull();
    const snap = a.snapshot();
    (snap.tile[0] as unknown as Record<string, unknown>).pinned = 5;
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.pinned).toBeNull();
  });

  it('keeps the hidden +1 button choice and syncs it', async () => {
    const a = await newStore();
    const input = {
      name: 'Poids',
      icon: null,
      color: null,
      polarity: 'neutral' as const,
      display_mode: 'frequency' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile(input);
    expect(a.getTile(t.id)!.hide_log).toBeNull();
    a.saveTile({ ...input, id: t.id, hide_log: 1 });
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.hide_log).toBe(1);
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.hide_log).toBe(1);
    a.saveTile({ ...input, id: t.id, hide_log: 0 });
    expect(a.getTile(t.id)!.hide_log).toBeNull();
    const snap = a.snapshot();
    (snap.tile[0] as unknown as Record<string, unknown>).hide_log = 5;
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.hide_log).toBeNull();
  });

  it('saves and syncs what the tile shows, and rejects unknown choices', async () => {
    const a = await newStore();
    const input = {
      name: 'Bière',
      icon: null,
      color: null,
      polarity: 'bad' as const,
      display_mode: 'abstinence' as const,
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    };
    const t = a.saveTile({ ...input, display: 'measure:f1:sum:week' });
    expect(a.getTile(t.id)!.display).toBe('measure:f1:sum:week');
    a.saveTile({ ...input, id: t.id });
    expect(a.getTile(t.id)!.display).toBe('measure:f1:sum:week');
    a.saveTile({ ...input, id: t.id, display: 'whatever' });
    expect(a.getTile(t.id)!.display).toBeNull();

    // From the tile: the older columns follow, for older apps.
    a.setDisplay(t.id, 'count');
    expect(a.getTile(t.id)).toMatchObject({ display: 'count', display_mode: 'frequency', show_next: null });
    a.setDisplay(t.id, 'next');
    expect(a.getTile(t.id)).toMatchObject({ display: 'next', display_mode: 'frequency', show_next: 1 });
    a.setDisplay(t.id, null);
    expect(a.getTile(t.id)).toMatchObject({ display: null, show_next: null });

    a.setDisplay(t.id, 'avg');
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.getTile(t.id)!.display).toBe('avg');
    const snap = a.snapshot();
    snap.tile[0].display = 'measure:x:sum:year';
    snap.tile[0].updated_at = 'z' + snap.tile[0].updated_at;
    b.merge(snap);
    expect(b.getTile(t.id)!.display).toBeNull();
  });

  it('enregistre la fin des périodes et refuse une fin avant le début', async () => {
    const a = await newStore();
    const t = a.saveTile({
      name: 'Sommeil',
      icon: null,
      color: null,
      polarity: 'neutral',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
      span: 1,
    });
    expect(a.getTile(t.id)!.span).toBe(1);
    const running = a.saveEvent({ tile_id: t.id, occurred_at: '2026-11-27T22:10:00.000Z', ended_at: null });
    expect(running.ended_at).toBeNull();
    const done = a.saveEvent({
      id: running.id,
      tile_id: t.id,
      occurred_at: running.occurred_at,
      ended_at: '2026-11-28T05:35:00.000Z',
    });
    expect(done.ended_at).toBe('2026-11-28T05:35:00.000Z');
    // Editing the note keeps the end.
    expect(
      a.saveEvent({ id: running.id, tile_id: t.id, occurred_at: running.occurred_at, note: 'bien dormi' }).ended_at,
    ).toBe(done.ended_at);
    expect(() =>
      a.saveEvent({ tile_id: t.id, occurred_at: '2026-11-28T05:00:00.000Z', ended_at: '2026-11-28T04:00:00.000Z' }),
    ).toThrow();
    const b = await newStore();
    b.merge(a.snapshot());
    expect(b.listEvents(t.id)[0].ended_at).toBe(done.ended_at);
    expect(b.getTile(t.id)!.span).toBe(1);
  });
});

describe('Store: merging tiles', () => {
  const base = {
    icon: null,
    color: null,
    polarity: 'neutral' as const,
    display_mode: 'frequency' as const,
    goal_kind: null,
    goal_count: null,
    goal_period: null,
  };

  async function setup() {
    const s = await newStore();
    const walk = s.saveTile({ ...base, name: 'Marche' }, [
      { name: 'Distance', unit: 'km' },
      { name: 'Durée', unit: 'min' },
    ]);
    const hike = s.saveTile({ ...base, name: 'Randonnée' }, [
      { name: 'Distance', unit: 'km' },
      { name: 'Énergie', unit: 'kcal' },
    ]);
    const wf = s.listFields(walk.id);
    const hf = s.listFields(hike.id);
    s.saveEvent({ tile_id: walk.id, occurred_at: '2026-01-01T10:00:00Z', measures: { [wf[0].id]: 3 } });
    s.saveEvent({
      tile_id: hike.id,
      occurred_at: '2026-01-02T10:00:00Z',
      measures: { [hf[0].id]: 12, [hf[1].id]: 900 },
    });
    s.saveEvent({ tile_id: hike.id, occurred_at: '2026-01-01T10:00:00Z', measures: { [hf[0].id]: 3 } });
    return { s, walk, hike, wf, hf };
  }

  it('previews entries and duplicates without writing', async () => {
    const { s, walk, hike } = await setup();
    expect(s.previewMerge(walk.id, [hike.id])).toEqual([{ id: hike.id, name: 'Randonnée', entries: 2, duplicates: 1 }]);
    expect(s.listEvents(hike.id)).toHaveLength(2);
  });

  it('moves entries, maps measures, keeps duplicates in the trash, and undoes', async () => {
    const { s, walk, hike, wf, hf } = await setup();
    const r = s.mergeTiles(walk.id, [{ id: hike.id, fields: { [hf[0].id]: wf[0].id, [hf[1].id]: 'new' } }]);
    expect(r).toMatchObject({ moved: 1, duplicates: 1 });
    expect(s.getTile(hike.id)).toBeNull();
    expect(s.listDeletedTiles().map((t) => t.id)).toContain(hike.id);
    const fields = s.listFields(walk.id);
    expect(fields.map((f) => f.name)).toEqual(['Distance', 'Durée', 'Énergie']);
    const moved = s.listEvents(walk.id).find((e) => e.occurred_at.startsWith('2026-01-02'))!;
    expect(moved.measures).toEqual({ [wf[0].id]: 12, [fields[2].id]: 900 });
    expect(s.listEvents(walk.id)).toHaveLength(2);

    s.undoMerge(r.undo);
    expect(s.getTile(hike.id)).not.toBeNull();
    expect(s.listEvents(hike.id)).toHaveLength(2);
    expect(s.listEvents(walk.id)).toHaveLength(1);
    expect(s.listFields(walk.id)).toHaveLength(2);
    expect(s.listEvents(hike.id).find((e) => e.occurred_at.startsWith('2026-01-02'))!.measures).toEqual({
      [hf[0].id]: 12,
      [hf[1].id]: 900,
    });
  });

  it('drops a value mapped to nothing', async () => {
    const { s, walk, hike, hf } = await setup();
    s.mergeTiles(walk.id, [{ id: hike.id, fields: { [hf[0].id]: null, [hf[1].id]: null } }]);
    expect(s.listEvents(walk.id).find((e) => e.occurred_at.startsWith('2026-01-02'))!.measures).toBeNull();
  });

  it('points the Apple Health rules at the target', async () => {
    const { s, walk, hike, wf, hf } = await setup();
    s.setMeta(
      'health.rules',
      JSON.stringify({
        hiking: { tile: hike.id, aggregation: 'sum', fields: { distance: hf[0].id, energy: hf[1].id } },
        other: { tile: null, aggregation: 'sum', fields: {} },
      }),
    );
    s.mergeTiles(walk.id, [{ id: hike.id, fields: { [hf[0].id]: wf[0].id, [hf[1].id]: null } }]);
    const rules = JSON.parse(s.getMeta('health.rules')!);
    expect(rules.hiking).toEqual({
      tile: walk.id,
      aggregation: 'sum',
      fields: { distance: wf[0].id, energy: null },
    });
    expect(rules.other.tile).toBeNull();
  });

  it('gives the Apple Health rules back when the merge is undone', async () => {
    const { s, walk, hike, wf, hf } = await setup();
    const before = JSON.stringify({ hiking: { tile: hike.id, aggregation: 'sum', fields: { distance: hf[0].id } } });
    s.setMeta('health.rules', before);
    const { undo } = s.mergeTiles(walk.id, [{ id: hike.id, fields: { [hf[0].id]: wf[0].id } }]);
    expect(undo.meta).toMatchObject({ 'health.rules': before });
    expect(s.getMeta('health.rules')).not.toBe(before);
    s.undoMerge(undo);
    expect(s.getMeta('health.rules')).toBe(before);
  });

  it('converts values when the units differ (metres into kilometres)', async () => {
    const s = await newStore();
    const a = s.saveTile({ ...base, name: 'Walk' }, [{ name: 'Distance', unit: 'km' }]);
    const b = s.saveTile({ ...base, name: 'Old walk' }, [
      { name: 'Distance', unit: 'm' },
      { name: 'Weight', unit: 'kg' },
    ]);
    const [af] = s.listFields(a.id);
    const bf = s.listFields(b.id);
    s.saveEvent({
      tile_id: b.id,
      occurred_at: '2026-01-02T10:00:00Z',
      measures: { [bf[0].id]: 2500, [bf[1].id]: 70 },
    });
    s.mergeTiles(a.id, [{ id: b.id, fields: { [bf[0].id]: af.id, [bf[1].id]: af.id } }]);
    // metres become kilometres; kg cannot convert to km, so it is copied as it is (the last one wins here)
    const [e] = s.listEvents(a.id);
    expect(Object.values(e.measures!)).toEqual([70]);
    const c = s.saveTile({ ...base, name: 'C' }, [{ name: 'Distance', unit: 'km' }]);
    const d = s.saveTile({ ...base, name: 'D' }, [{ name: 'Distance', unit: 'm' }]);
    const cf = s.listFields(c.id)[0];
    const df = s.listFields(d.id)[0];
    s.saveEvent({ tile_id: d.id, occurred_at: '2026-02-02T10:00:00Z', measures: { [df.id]: 2500 } });
    s.mergeTiles(c.id, [{ id: d.id, fields: { [df.id]: cf.id } }]);
    expect(s.listEvents(c.id)[0].measures).toEqual({ [cf.id]: 2.5 });
  });

  it('refuses a missing target', async () => {
    const { s } = await setup();
    expect(() => s.mergeTiles('nope', [])).toThrow();
  });
});

describe('source looks', () => {
  it('keeps a name and icon per source, syncs them, and lets the newest write win', async () => {
    const a = await newStore();
    a.setSourceLook('strava', ' Sorties ', '🚵');
    a.setSourceLook('hand', null, '✏️');
    expect(a.sourceLooks().sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: 'hand', name: null, icon: '✏️' },
      { id: 'strava', name: 'Sorties', icon: '🚵' },
    ]);
    // Long texts are cut to what the server accepts, counting characters and not code units.
    a.setSourceLook('x', 'n'.repeat(80), '😀'.repeat(20));
    const [x] = a.sourceLooks().filter((r) => r.id === 'x');
    expect([...x.name!].length).toBe(60);
    expect([...x.icon!].length).toBe(16);

    const b = await newStore();
    const sent = a.changesSince('');
    expect(sent.source_look).toHaveLength(3);
    expect(b.merge(sent).byTable.source_look).toEqual({ inserted: 3, updated: 0, ignored: 0 });
    expect(b.sourceLooks().find((r) => r.id === 'strava')).toEqual({ id: 'strava', name: 'Sorties', icon: '🚵' });
    // The same rows again change nothing, an older one does not win, a newer one does.
    expect(b.merge(sent).byTable.source_look).toEqual({ inserted: 0, updated: 0, ignored: 3 });
    b.setSourceLook('strava', 'Sport', null);
    expect(a.merge(b.changesSince('')).byTable.source_look).toMatchObject({ updated: 1 });
    expect(a.sourceLooks().find((r) => r.id === 'strava')).toEqual({ id: 'strava', name: 'Sport', icon: null });
    // Rows without a key or a stamp are refused.
    expect(
      a.merge({
        tile: [],
        tile_field: [],
        event: [],
        source_look: [
          { id: '', updated_at: 'z', name: null, icon: null, device_id: 'd' },
          { id: 'k', updated_at: '', name: null, icon: null, device_id: 'd' },
        ],
      }).byTable.source_look.ignored,
    ).toBe(2);
  });
});
