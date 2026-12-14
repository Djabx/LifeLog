import { describe, expect, it } from 'vitest';
import { Store } from './store';
import { connectorsOf } from '../connectors/manifest';
import { fixtures } from '../connectors/fixtures';
import { memorySql } from '../../test/sqlite';

const tile = {
  name: 'T',
  icon: null,
  color: null,
  polarity: 'neutral' as const,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

async function withSources(sources: (string | null)[]) {
  const sql = await memorySql();
  const s = new Store(sql);
  const t = s.saveTile(tile, []);
  for (const [i, source] of sources.entries()) {
    sql.run(
      'INSERT INTO event (id, tile_id, occurred_at, tz_offset, source, created_at, updated_at, device_id) VALUES (?, ?, ?, 0, ?, ?, ?, ?)',
      [
        `e${String(i).padStart(2, '0')}`,
        t.id,
        '2026-12-01T10:00:00.000Z',
        source,
        '2026-12-01T10:00:00.000Z',
        '2026-12-01T10:00:00.000Z',
        'd',
      ],
    );
  }
  return { sql, s, t };
}

describe('event.source_kind', () => {
  it("says the same as the connectors' rules, for every real source shape", async () => {
    const odd = [
      { trace: 5, uid: 'u' },
      { trace: 'gpx' },
      { lichess: 'x', uid: 'u' },
      { sha: 1, forge: 2 },
      { health: 5, uid: 'u', cal: 'x' },
      { uid: 'u', feed: 'f', trace: 'gpx' },
      { lichess: 'game', trace: 'gpx', uid: 'u' },
    ];
    const raws = [
      ...fixtures.sources.map((x) => JSON.stringify(x.source)),
      ...odd.map((x) => JSON.stringify(x)),
      null,
      'not json',
      '"text"',
      '{"note":"x"}',
    ];
    const { sql } = await withSources(raws);
    const kinds = sql.all<{ source: string | null; source_kind: string | null }>(
      'SELECT source, source_kind FROM event ORDER BY id',
    );
    expect(kinds.map((r) => r.source_kind)).toEqual(raws.map((r) => connectorsOf(r)[0]?.id ?? null));
  });

  it('is indexed and keeps the other sources of a merged outing in source_also', async () => {
    const { sql } = await withSources([
      JSON.stringify({ trace: 'fit', uid: 'strava:1', from: 'strava', also: ['health'] }),
    ]);
    const [r] = sql.all<{ source_kind: string; source_also: string }>('SELECT source_kind, source_also FROM event');
    expect(r).toEqual({ source_kind: 'strava', source_also: '["health"]' });
    const plan = sql
      .all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT id FROM event WHERE source_kind = 'strava'")
      .map((p) => p.detail)
      .join(' ');
    expect(plan).toContain('event_by_source_kind');
  });

  it('is added to a database made before it existed, and rebuilt when the rules change', async () => {
    const sql = await memorySql();
    const first = new Store(sql);
    first.saveTile(tile, []);
    // A device from before: no column, no index, no memory of the rules.
    sql.exec('DROP INDEX event_by_source_kind');
    sql.exec('DROP INDEX event_by_source_also');
    sql.exec('ALTER TABLE event DROP COLUMN source_kind');
    sql.exec('ALTER TABLE event DROP COLUMN source_also');
    sql.exec("DELETE FROM meta WHERE key = 'source_kind_rules'");
    const second = new Store(sql);
    expect(sql.all<{ name: string }>('PRAGMA table_xinfo(event)').map((c) => c.name)).toContain('source_kind');
    // The rules changed since: it is rebuilt rather than left stale.
    sql.run("UPDATE meta SET value = 'old rules' WHERE key = 'source_kind_rules'");
    new Store(sql);
    expect(second.getMeta('source_kind_rules')).not.toBe('old rules');
    // And a database already up to date is left alone.
    new Store(sql);
  });

  it('stays on the device: neither synced nor exported', async () => {
    const { s } = await withSources([JSON.stringify({ lichess: 'game', uid: 'g' })]);
    expect(Object.keys(s.changesSince('').event[0])).not.toContain('source_kind');
    expect(Object.keys(s.snapshot().event[0])).not.toContain('source_also');
    expect(JSON.stringify(s.exportJson())).not.toContain('source_kind');
  });

  it('follows a change of the source', async () => {
    const { sql } = await withSources([JSON.stringify({ lichess: 'game', uid: 'g' })]);
    sql.run('UPDATE event SET source = ?', [JSON.stringify({ health: 'w', uid: 'a' })]);
    expect(sql.all<{ source_kind: string }>('SELECT source_kind FROM event')).toEqual([{ source_kind: 'health' }]);
  });

  it('feeds the import summary and the tags, counting the sources of a merged outing', async () => {
    const { s, t } = await withSources([
      JSON.stringify({ health: 'w', uid: 'a', h: 'x' }),
      JSON.stringify({ trace: 'fit', uid: 'strava:1', from: 'strava', also: ['health'] }),
      JSON.stringify({ trace: 'gpx', uid: 'f', h: 'x' }),
      JSON.stringify({ lichess: 'game', uid: 'g' }),
    ]);
    const sum = Object.fromEntries(s.importSummary().map((x) => [x.kind, x.count]));
    expect(sum).toEqual({ health: 2, strava: 1, trace: 1 });
    expect(s.tagSources({ health: 'Santé', lichess: 'Lichess' })).toBe(1);
    expect(s.getTile(t.id)?.tags).toContain('Santé');
  });

  it('tags a tile holding Steam entries', async () => {
    const { s, t } = await withSources([JSON.stringify({ steam: 'playtime', uid: '1:2:3', game: 'Valheim' })]);
    expect(s.tagSources({ steam: 'Steam' })).toBe(1);
    expect(s.getTile(t.id)?.tags).toContain('Steam');
  });
});
