import { describe, expect, it } from 'vitest';
import { originGroup } from './origin-group';

describe('originGroup', () => {
  it('names the connector, and the account or calendar of those that have several', () => {
    expect(originGroup(null)).toBe('');
    expect(originGroup('not json')).toBe('');
    expect(originGroup('{"nope":1}')).toBe('');
    expect(originGroup(JSON.stringify({ forge: 'acc1', kind: 'github', sha: 'x' }))).toBe('forge:acc1');
    expect(originGroup(JSON.stringify({ feed: 'f1', cal: 'Perso', uid: 'u' }))).toBe('calendar:f1');
    expect(originGroup(JSON.stringify({ health: 'HKQuantityTypeIdentifierStepCount' }))).toBe('health:');
  });
});

describe('originGroupSql', () => {
  it('groups entries in SQL as originGroup does', async () => {
    const { Store } = await import('./db/store');
    const { memorySql } = await import('../test/sqlite');
    const { originGroupSql } = await import('./connectors/manifest');
    const sql = await memorySql();
    const s = new Store(sql);
    const t = s.saveTile(
      {
        name: 'x',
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
    const sources = [
      null,
      'not json',
      JSON.stringify({ forge: 'acc1', kind: 'github', sha: 'a' }),
      JSON.stringify({ forge: 'acc2', kind: 'github', sha: 'b' }),
      JSON.stringify({ cal: 'Perso', uid: 'u' }),
      JSON.stringify({ feed: 'f1', cal: 'Perso', uid: 'v' }),
      JSON.stringify({ health: 'HKQuantityTypeIdentifierStepCount' }),
      JSON.stringify({ health: 'HKWorkoutActivityTypeRunning' }),
    ];
    for (const source of sources) {
      const e = s.saveEvent({ tile_id: t.id });
      sql.run('UPDATE event SET source = ? WHERE id = ?', [source, e.id]);
    }
    const rows = sql.all<{ source: string | null; g: string }>(`SELECT source, ${originGroupSql()} AS g FROM event`);
    expect(rows).toHaveLength(sources.length);
    for (const r of rows) expect(r.g, String(r.source)).toBe(originGroup(r.source));
    // Two forge accounts, two calendars, Apple Health as one, and an unreadable source.
    expect(s.originSamples()).toHaveLength(6);
  });
});
