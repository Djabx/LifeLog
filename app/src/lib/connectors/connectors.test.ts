import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';
import { fr } from '../i18n/fr';
import { en } from '../i18n/en';
import { PUZZLE_TOKEN_PAGE } from '../io/lichess';
import { connectorsOf, formDefaults, MANIFESTS, matches, PRIORITY, sourceButtons } from './manifest';
import fixtures from './fixtures/ids.json';
import schema from './manifest.schema.json';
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
  it('follows its JSON Schema (and the schema rejects what it should)', () => {
    const ajv = new Ajv({ allErrors: true, strict: true, strictRequired: false, validateFormats: false });
    const check = ajv.compile(schema);
    for (const m of Object.values(MANIFESTS)) expect(check(m), `${m.id}: ${ajv.errorsText(check.errors)}`).toBe(true);
    const lichess = MANIFESTS.lichess as unknown as Record<string, unknown>;
    for (const [what, bad] of [
      ['an unknown key', { ...lichess, nope: 1 }],
      ['no live part for a live connector', { ...lichess, live: undefined }],
      [
        'no import part for an import connector',
        { ...(MANIFESTS.health as unknown as Record<string, unknown>), import: undefined },
      ],
      ['a bad dedupe', { ...lichess, dedupe: { group: 'outing' } }],
      ['a bad id', { ...lichess, id: 'Lichess' }],
      ['a bad auth', { ...lichess, auth: ['password'] }],
      ['a form field without a type', { ...lichess, form: { fields: [{ key: 'a', label: 'x' }] } }],
    ] as const) {
      expect(check(JSON.parse(JSON.stringify(bad))), what).toBe(false);
    }
  });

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
    const tags = Object.values(MANIFESTS)
      .map((m) => m.tag)
      .filter(Boolean);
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

  it('has account forms that are consistent and fully translated', () => {
    const forms = Object.values(MANIFESTS).filter((m) => m.form);
    expect(forms.map((m) => m.id)).toContain('lichess');
    for (const m of forms) {
      const f = m.form!;
      const keys = f.fields.map((x) => x.key);
      expect(new Set(keys).size, `${m.id} keys`).toBe(keys.length);
      const texts = [
        f.intro,
        f.outro,
        ...f.fields.flatMap((x) => [x.label, x.help, x.help_stored, x.link?.label, x.needs?.message]),
      ].filter(Boolean) as string[];
      for (const k of texts) {
        expect(k in fr, `${m.id}: ${k} in fr`).toBe(true);
        expect(k in en, `${m.id}: ${k} in en`).toBe(true);
      }
      for (const x of f.fields)
        if (x.needs)
          expect(f.fields.find((y) => y.key === x.needs!.field)?.type, `${m.id}.${x.key} needs a secret`).toBe(
            'secret',
          );
      for (const g of f.at_least_one ?? [])
        for (const k of g) expect(f.fields.find((y) => y.key === k)?.type, `${m.id}.${k}`).toBe('checkbox');
    }
  });

  it('starts a form empty, with its checkboxes at their default', () => {
    expect(formDefaults(MANIFESTS.lichess.form!)).toEqual({ username: '', token: '', games: true, puzzles: false });
  });

  it('gives the same token page as the browser reading of Lichess', () => {
    expect(MANIFESTS.lichess.form!.fields.find((f) => f.key === 'token')?.link?.url).toBe(PUZZLE_TOKEN_PAGE);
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
