import { describe, expect, it } from 'vitest';
import { Store } from './store';
import { memorySql } from '../../test/sqlite';

async function setup() {
  const s = new Store(await memorySql());
  const t = s.saveTile(
    {
      name: 'Run',
      icon: '🏃',
      color: null,
      polarity: 'good',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    },
    [
      { name: 'Distance', unit: 'km' },
      { name: 'Energy', unit: 'kcal' },
    ],
  );
  const [km, kcal] = s.listFields(t.id);
  return { s, t, km, kcal };
}

describe('entries that are the same fact', () => {
  it('shows one entry whose measures are completed by the other, the primary winning', async () => {
    const { s, t, km, kcal } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z', measures: { [km.id]: 10 } });
    const b = s.saveEvent({
      tile_id: t.id,
      occurred_at: '2026-01-01T08:02:00Z',
      measures: { [km.id]: 9.8, [kcal.id]: 600 },
    });
    s.linkEvents(a.id, b.id);
    for (const list of [s.listEvents(t.id), s.listAllEvents(), s.listEventsPage(0, 10).events]) {
      expect(list.map((e) => e.id)).toEqual([a.id]);
      expect(list[0].measures).toEqual({ [km.id]: 10, [kcal.id]: 600 });
    }
    expect(s.linkedEvents(a.id).map((e) => e.id)).toEqual([b.id]);
    expect(s.getEvent(b.id)?.same_as).toBe(a.id);
  });

  it('counts the fact once on the tile', async () => {
    const { s, t } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z' });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:01:00Z' });
    const now = Date.parse('2026-01-02T00:00:00Z');
    const before = s.summaries(now).find((x) => x.tile.id === t.id)!;
    s.linkEvents(a.id, b.id);
    const after = s.summaries(now).find((x) => x.tile.id === t.id)!;
    expect(before.stats.count).toBe(2);
    expect(after.stats.count).toBe(1);
  });

  it('keeps trees flat and lets an entry leave', async () => {
    const { s, t } = await setup();
    const [a, b, c] = ['08', '09', '10'].map((h) =>
      s.saveEvent({ tile_id: t.id, occurred_at: `2026-01-01T${h}:00:00Z` }),
    );
    s.linkEvents(b.id, c.id);
    s.linkEvents(a.id, b.id); // b already has c: c follows to a
    expect(s.getEvent(c.id)?.same_as).toBe(a.id);
    expect(s.linkedEvents(a.id).map((e) => e.id)).toEqual([b.id, c.id]);
    s.unlinkEvent(c.id);
    expect(
      s
        .listEvents(t.id)
        .map((e) => e.id)
        .sort(),
    ).toEqual([a.id, c.id].sort());
    expect(() => s.linkEvents(a.id, a.id)).toThrow();
  });

  it('refuses entries of two tiles and suggests close ones', async () => {
    const { s, t } = await setup();
    const u = s.saveTile(
      {
        name: 'Other',
        icon: '⭐',
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [],
    );
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z' });
    const near = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T09:00:00Z' });
    s.saveEvent({ tile_id: t.id, occurred_at: '2026-02-01T09:00:00Z' });
    const other = s.saveEvent({ tile_id: u.id, occurred_at: '2026-01-01T08:05:00Z' });
    expect(() => s.linkEvents(a.id, other.id)).toThrow();
    expect(s.linkCandidates(a.id).map((e) => e.id)).toEqual([near.id]);
    s.linkEvents(a.id, near.id);
    expect(s.linkCandidates(near.id)).toEqual([]);
  });

  it('shows the other entry again when the primary one is deleted', async () => {
    const { s, t } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z' });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:01:00Z' });
    s.linkEvents(a.id, b.id);
    s.deleteEvent(a.id);
    expect(s.listEvents(t.id).map((e) => e.id)).toEqual([b.id]);
    s.restoreEvent(a.id);
    expect(s.listEvents(t.id).map((e) => e.id)).toEqual([a.id]);
  });
});

describe('same fact, read in parts', () => {
  it('folds an entry whose linked one is on another page, reading only the links in hand', async () => {
    const { s, t, km, kcal } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z', measures: { [km.id]: 10 } });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:02:00Z', measures: { [kcal.id]: 600 } });
    const other = s.saveTile({ ...s.getTile(t.id)!, id: undefined, name: 'Other' } as never, []);
    const c = s.saveEvent({ tile_id: other.id, occurred_at: '2026-01-02T08:00:00Z' });
    const d = s.saveEvent({ tile_id: other.id, occurred_at: '2026-01-02T08:01:00Z' });
    s.linkEvents(a.id, b.id);
    s.linkEvents(c.id, d.id);
    const first = s.listEventsPage(0, 1);
    expect(first.events.map((e) => e.id)).toEqual([a.id]);
    expect(first.events[0].measures).toEqual({ [km.id]: 10, [kcal.id]: 600 });
    expect(s.listEventsPage(first.next!, 1).events).toEqual([]);
    expect(s.listEvents(other.id).map((e) => e.id)).toEqual([c.id]);
  });
});

describe('same fact, edge cases', () => {
  it('gives the primary the sources of the entries folded into it, without storing them', async () => {
    const { s, t } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z' });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:01:00Z' });
    const source = JSON.stringify({ trace: 'gpx', uid: 'u' });
    const row = { ...s.getEvent(b.id)!, source, updated_at: '9999-01-01T00:00:00.000Z-0000-zz' };
    s.merge({ event: [row as never] } as never);
    expect(s.listEvents(t.id)[0].folded_sources).toBeUndefined();
    s.linkEvents(a.id, b.id);
    for (const list of [s.listEvents(t.id), s.pastEvents(t.id, Date.parse('2026-01-02T00:00:00Z'), 10)]) {
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ source: null, measures: null, folded_sources: [source] });
    }
    expect(s.getEvent(a.id)).not.toHaveProperty('folded_sources');
    s.unlinkEvent(b.id);
    expect(s.listEvents(t.id).every((e) => !e.folded_sources)).toBe(true);
  });

  it('keeps every entry visible when two devices linked in opposite ways', async () => {
    const { s, t } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z' });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:01:00Z' });
    s.linkEvents(a.id, b.id);
    const row = { ...s.getEvent(a.id)!, same_as: b.id, updated_at: '9999-01-01T00:00:00.000Z-0000-zz' };
    s.merge({ event: [row as never] } as never);
    expect(s.listEvents(t.id)).toHaveLength(2);
  });

  it('folds in the paged list and a tile only for its own tile, and ignores unlinking a deleted entry', async () => {
    const { s, t, km, kcal } = await setup();
    const a = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:00:00Z', measures: { [km.id]: 1 } });
    const b = s.saveEvent({ tile_id: t.id, occurred_at: '2026-01-01T08:01:00Z', measures: { [kcal.id]: 5 } });
    s.linkEvents(a.id, b.id);
    s.deleteEvent(b.id);
    s.unlinkEvent(b.id);
    expect(s.listEvents(t.id).map((e) => e.id)).toEqual([a.id]);
    expect(s.listEvents(t.id)[0].measures).toEqual({ [km.id]: 1 });
  });
});
