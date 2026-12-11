import { describe, expect, it } from 'vitest';
import { connectorsOf, MANIFESTS, matches, PRIORITY, sourceButtons } from './manifest';
import fixtures from './fixtures/ids.json';
import { nameUuid } from '../db/ids';
import { calendarEventId } from '../io/ics';
import { healthEventId } from '../health/plan';
import { lichessEventId } from '../io/lichess';
import { traceEventId } from '../io/trace-import';

type Args = Record<string, string | number | null>;

/** The id each connector computes, in the app (the commit one only exists on the server). */
const computeApp: Record<string, ((a: Args) => Promise<string>) | null> = {
  calendar: (a) => calendarEventId(a.tracker as string, a.uid as string, a.recurrence as string | null),
  forge: null,
  health: (a) => healthEventId(a.tracker as string, a.uid as string),
  lichess: (a) => lichessEventId(a.tracker as string, a.kind as 'game' | 'puzzle', a.uid as string),
  trace: (a) => traceEventId(a.tracker as string, a.uid as string),
  strava: (a) => traceEventId(a.tracker as string, `strava:${a.uid}`),
};

describe('connector manifests', () => {
  it('has one manifest per id, with its own file name', () => {
    expect(Object.keys(MANIFESTS).sort()).toEqual(['calendar', 'forge', 'health', 'lichess', 'strava', 'trace']);
  });

  it('is coherent: where it runs, dedupe ranks, tags', () => {
    const ranks = new Map<string, number[]>();
    for (const m of Object.values(MANIFESTS)) {
      expect(m.kinds.length).toBeGreaterThan(0);
      for (const k of m.kinds) expect(m[k], `${m.id} says it is ${k} but not where`).toBeTruthy();
      if (m.kinds.includes('live')) expect(m.schedule?.interval_min, m.id).toBeGreaterThan(0);
      if (m.dedupe) ranks.set(m.dedupe.group, [...(ranks.get(m.dedupe.group) ?? []), m.dedupe.rank]);
    }
    for (const [group, r] of ranks) expect(new Set(r).size, `ranks of ${group} must differ`).toBe(r.length);
    const tags = Object.values(MANIFESTS).map((m) => m.tag).filter(Boolean);
    expect(new Set(tags).size).toBe(tags.length);
  });

  it('names an entry the same way the app does (shared fixtures, also run by the server tests)', async () => {
    for (const c of fixtures.cases) {
      const compute = computeApp[c.connector];
      // The app never makes an epoch id (only the server's linked sources have epochs).
      if (!compute || (c.args as { epoch?: number }).epoch) continue;
      expect(await compute(c.args as unknown as Args), `${c.connector}: ${c.name}`).toBe(c.expected);
    }
  });

  it('gives a name to every source that has a button or can be merged', () => {
    for (const m of Object.values(MANIFESTS)) if (m.tracker_button || m.dedupe) expect(m.origin, m.id).toBeTruthy();
  });

  it('lists every connector in the priority order, and the source buttons in it', () => {
    expect([...PRIORITY].sort()).toEqual(Object.keys(MANIFESTS).sort());
    expect(sourceButtons().map((m) => m.id)).toEqual(['health', 'strava', 'lichess']);
  });

  it('has fixtures for every connector, built from its declared recipe', async () => {
    for (const m of Object.values(MANIFESTS)) {
      const own = fixtures.cases.filter((c) => c.connector === m.id);
      expect(own.length, `fixtures of ${m.id}`).toBeGreaterThan(0);
      for (const c of own) {
        const a = c.args as unknown as Args;
        const parts = m.ids.parts.map((p) => {
          const v = a[p];
          const s = v == null ? '' : String(v);
          return p === 'uid' && m.ids.uid_prefix ? m.ids.uid_prefix + s : p === 'sha' ? s.toLowerCase() : s;
        });
        if (a.epoch) parts[parts.length - 1] += `\n${a.epoch}`;
        // The epoch of a calendar comes after an empty recurrence: same bytes as the server's `\n{epoch}`.
        expect(await nameUuid(m.ids.namespace, ...parts), `${m.id}: ${c.name}`).toBe(c.expected);
      }
    }
  });
});

describe('event.source shapes', () => {
  it('matches each real source to exactly its connector', () => {
    for (const s of fixtures.sources) {
      const found = connectorsOf(JSON.stringify(s.source)).map((m) => m.id);
      expect(found, JSON.stringify(s.source)).toEqual([s.connector]);
    }
  });

  it('matches nothing for a hand-typed entry or unreadable JSON', () => {
    expect(connectorsOf(null)).toEqual([]);
    expect(connectorsOf('')).toEqual([]);
    expect(connectorsOf('not json')).toEqual([]);
    expect(connectorsOf('"text"')).toEqual([]);
    expect(connectorsOf('{"note":"x"}')).toEqual([]);
  });

  it('reads the rules', () => {
    expect(matches({ has: ['a'] }, { a: null })).toBe(false);
    expect(matches({ has: ['a'] }, { a: 1 })).toBe(false);
    expect(matches({ in: { a: ['x', 'y'] } }, { a: 'y' })).toBe(true);
    expect(matches({ in: { a: ['x'] } }, { a: 'z' })).toBe(false);
    expect(matches({ any: ['a', 'b'] }, { b: 'x' })).toBe(true);
    expect(matches({ absent: ['a'] }, { a: 'x' })).toBe(false);
    expect(matches({ equals: { a: 'x' } }, { a: 'y' })).toBe(false);
    expect(matches({ differs: { a: 'x' } }, { a: 'y' })).toBe(true);
  });
});
