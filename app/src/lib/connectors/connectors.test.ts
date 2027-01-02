import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';
import { hasKey } from '../i18n/index.svelte';
import { CONNECTOR_IDS } from '../i18n/fr';
import {
  accountConnectors,
  iconForType,
  typeOf,
  connectorsOf,
  formDefaults,
  MANIFESTS,
  matches,
  sourceButtons,
  byPriority,
  secretForm,
} from './manifest';
import { fixtures } from './fixtures';
import schema from '../../../../connectors/manifest.schema.json';
import { bodyTransforms, linkHooks, submitBody } from './form-hooks';
import { defaultInstance, FORGE_ICONS, FORGE_KINDS, type ForgeKind } from '../../../../connectors/forge/app/forges';
import { nameUuid } from '../db/ids';
import { APPS } from './registry';
import { traceEventId } from '../io/trace-import';

type Args = Record<string, string | number | null>;

/** The id each connector computes, in the app (the commit one only exists on the server; the trace one is core). */
const computeApp = (id: string): ((a: Args) => Promise<string>) | null =>
  id === 'trace' ? (a) => traceEventId(a.tile as string, a.uid as string) : (APPS[id]?.eventId ?? null);

describe('connector manifests', () => {
  it('has the common rules run on every connector the app reads or imports on its own (ADR 0066)', () => {
    const files = import.meta.glob<string>('../../../../connectors/*/app/contract.test.ts', {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    for (const m of Object.values(MANIFESTS)) {
      if (!m.live?.browser && !m.import?.browser) continue;
      const file = `connectors/${m.id}/app/contract.test.ts`;
      expect(files[`../../../../${file}`], `${file}: call \`contract\``).toMatch(/^contract\(\{$/m);
    }
  });

  it('offers one way to read a history again: put back what it brought, or complete it (ADR 0098)', () => {
    for (const m of Object.values(MANIFESTS)) expect(!!m.reread && m.ids.epoch, m.id).toBe(false);
  });

  it('follows its JSON Schema (and the schema rejects what it should)', () => {
    const ajv = new Ajv({
      allErrors: true,
      strict: true,
      strictRequired: false,
      allowUnionTypes: true,
      validateFormats: false,
    });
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
      ['a tag without an origin', { ...lichess, origin: null }],
      ['no icon', { ...lichess, icon: '' }],
      ['no tag key', { ...lichess, tag: undefined }],
      ['a stream without a group', { ...lichess, streams: [{ key: 'a', name: 'x', icon: '♟️', fields: [] }] }],
      ['a form field without a type', { ...lichess, form: { fields: [{ key: 'a', label: 'x' }] } }],
    ] as const) {
      expect(check(JSON.parse(JSON.stringify(bad))), what).toBe(false);
    }
  });

  it('matches activity types ignoring case, accents and spacing', () => {
    const m = { icon: '🟧', types: [{ key: 'run', icon: '🏃', match: ['Course à pied', 'Run'] }] };
    expect(typeOf(m, ' COURSE  a pied')?.key).toBe('run');
    expect(typeOf(m, 'Swim')).toBeUndefined();
    expect(typeOf({}, 'Run')).toBeUndefined();
    expect(iconForType(m, 'run')).toBe('🏃');
    expect(iconForType(m, 'Swim')).toBe('🟧');
  });

  it('declares each type once with labels not shared with another type', () => {
    for (const m of Object.values(MANIFESTS)) {
      const seen = new Map<string, string>();
      for (const ty of m.types ?? [])
        for (const l of ty.match) {
          const k = l.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
          expect(seen.get(k) ?? ty.key, `${m.id}: ${l}`).toBe(ty.key);
          seen.set(k, ty.key);
        }
    }
  });

  it('has one manifest per id, with its own file name', () => {
    expect(Object.keys(MANIFESTS).sort()).toEqual([
      'calendar',
      'forge',
      'garmin',
      'health',
      'lichess',
      'steam',
      'strava',
      'trace',
    ]);
  });

  it('keeps the strings of a connector in its own namespace, in both languages', () => {
    const files = import.meta.glob<Record<string, string>>('../../../../connectors/*/i18n/*.json', {
      eager: true,
      import: 'default',
    });
    const byId: Record<string, Record<string, string[]>> = {};
    for (const [path, strings] of Object.entries(files)) {
      const [id, , lang] = path.split('/').slice(-3);
      (byId[id] ??= {})[lang.replace('.json', '')] = Object.keys(strings).sort();
      for (const k of Object.keys(strings)) expect(k.startsWith(`${id}.`) || k.startsWith(`serr.${id}.`), k).toBe(true);
    }
    expect(Object.keys(byId)).toContain('steam');
    // `t()` only types the namespaces listed in `CONNECTOR_IDS` (i18n/fr.ts).
    expect([...CONNECTOR_IDS].sort(), 'add the connector to CONNECTOR_IDS in i18n/fr.ts').toEqual(
      Object.keys(byId).sort(),
    );
    for (const [id, langs] of Object.entries(byId)) expect(langs.fr, id).toEqual(langs.en);
  });

  it('knows which connectors keep accounts from the manifest alone', () => {
    expect(accountConnectors().map((m) => m.id)).toEqual(['forge', 'garmin', 'lichess', 'steam', 'calendar']);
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
      const compute = computeApp(c.connector);
      // The app never makes an epoch id (only the server's linked sources have epochs).
      if (!compute || (c.args as { epoch?: number }).epoch) continue;
      expect(await compute(c.args as unknown as Args), `${c.connector}: ${c.name}`).toBe(c.expected);
    }
  });

  it('names, tags and groups every connector the same way, with texts that exist in both languages', () => {
    const langs = import.meta.glob<Record<string, string>>('../../../../connectors/*/i18n/*.json', {
      eager: true,
      import: 'default',
    });
    const text = (id: string, lang: string, key: string) =>
      Object.entries(langs).find(([p]) => p.endsWith(`/${id}/i18n/${lang}.json`))?.[1][key];
    for (const m of Object.values(MANIFESTS)) {
      if (m.tag) expect(m.tag, `${m.id}: the tag is the connector's id`).toBe(m.id);
      for (const lang of ['en', 'fr']) {
        const known = (key: string | null | undefined) =>
          !key || text(m.id, lang, key) !== undefined || hasKey(key, lang as 'en' | 'fr');
        expect(known(m.origin), `${m.id}: origin ${m.origin} in ${lang}`).toBe(true);
        expect(known(m.stats), `${m.id}: stats ${m.stats} in ${lang}`).toBe(true);
        for (const s of m.streams ?? []) {
          expect(known(s.name), `${m.id}: stream ${s.key} name in ${lang}`).toBe(true);
          // The tiles a stream makes join the group the tag names (the origin's text).
          if (m.tag && m.origin)
            expect(s.group, `${m.id}: stream ${s.key} group in ${lang}`).toBe(text(m.id, lang, m.origin));
        }
      }
    }
  });

  it('is not named by the core: no connector id as a string outside the connectors, translations and tests', () => {
    const files = import.meta.glob<string>(['../../**/*.{ts,svelte}', '!../../**/*.test.ts', '!../i18n/**'], {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    // Not the connector: `trace` is also the kind of an attached file (stored with the attachment).
    const allowed = new Set([
      '../db/attachments.ts:trace',
      '../db/route-map.ts:trace',
      '../ui/components/Attachments.svelte:trace',
    ]);
    const found: string[] = [];
    for (const [path, src] of Object.entries(files)) {
      if (path.includes('/connectors/manifests/')) continue;
      for (const id of Object.keys(MANIFESTS)) {
        const named = new RegExp(`(['"\`])${id}\\1`).test(src);
        const key = `${path.replace('../../', '../')}:${id}`;
        if (named && !allowed.has(key)) found.push(key);
      }
    }
    expect(found, 'a connector is named in the core: read it from the manifests (see ADR 0006)').toEqual([]);
  });

  it('is not named by the core in a string key or an import either (ADR 0045)', () => {
    const files = import.meta.glob<string>(['../../**/*.{ts,svelte}', '!../../**/*.test.ts', '!../i18n/**'], {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    // What is left, and why. The list may only shrink: move the string or the module to the connector.
    const allowed = new Set([
      // Not the connector: the GPX/FIT/TCX reader and the trace kind of an attached file are core file formats.
      '../db/api.ts:trace import',
      '../db/store.ts:trace import',
      // `'health.origin'` is a type for the origin keys of a manifest, not a string shown.
      '../origin.ts:health key',
      '../ui/screens/TileForm.svelte:health key',
      // Not the connector: the calendar heat map of the statistics.
      '../ui/components/StatsCalendar.svelte:calendar import',
      // Still the connector's: error codes and screens waiting for their move (ARCH-14 follow-up).
      '../server-errors.ts:calendar key',
      '../ui/components/DiscoveredTicks.svelte:calendar key',
      '../ui/components/GpxImport.svelte:trace key',
    ]);
    const found: string[] = [];
    for (const [path, src] of Object.entries(files)) {
      if (path.includes('/connectors/manifests/')) continue;
      for (const id of Object.keys(MANIFESTS)) {
        // `t('forge.kind.x')`, `` t(`forge.${k}`) ``: the strings of a connector are asked for by the connector.
        const key = new RegExp(`(['"\`])${id}\\.`).test(src);
        // `from '../forges'`, `from '../../lib/strava-import'`: a module made for one connector lives with it.
        const imported = new RegExp(`from '[^']*/${id}[a-z-]*'`).test(src);
        const where = `${path.replace('../../', '../')}:${id}${key ? ' key' : ' import'}`;
        if ((key || imported) && !allowed.has(where)) found.push(where);
      }
    }
    expect(found, 'a connector is named in the core: move it to connectors/<id>/app (see ADR 0045)').toEqual([]);
  });

  it('gives a name to every source that has a button or can be merged', () => {
    for (const m of Object.values(MANIFESTS)) if (m.tile_button || m.dedupe) expect(m.origin, m.id).toBeTruthy();
  });

  it('lists every connector in the priority order, and the source buttons in it', () => {
    expect(byPriority().map((m) => m.id)).toEqual([
      'forge',
      'health',
      'garmin',
      'strava',
      'trace',
      'lichess',
      'steam',
      'calendar',
    ]);
    expect(sourceButtons().map((m) => m.id)).toEqual([
      'forge',
      'health',
      'garmin',
      'strava',
      'lichess',
      'steam',
      'calendar',
    ]);
  });

  it('has account forms that are consistent and fully translated', () => {
    const forms = Object.values(MANIFESTS).flatMap((m) =>
      [m.form, m.settings].filter((f) => f).map((f) => ({ id: m.id, f: f! })),
    );
    expect(forms.map((m) => m.id).sort()).toEqual([
      'calendar',
      'calendar',
      'forge',
      'forge',
      'garmin',
      'garmin',
      'lichess',
      'lichess',
      'steam',
      'steam',
    ]);
    for (const { id: _id, f } of forms) {
      const m = { id: _id };
      const keys = f.fields.map((x) => x.key);
      expect(new Set(keys).size, `${m.id} keys`).toBe(keys.length);
      const texts = [
        f.intro,
        f.outro,
        f.submit?.busy,
        ...f.fields.flatMap((x) => [
          x.label,
          x.help,
          x.help_stored,
          x.link?.label,
          x.needs?.message,
          ...(x.options ?? []).map((o) => o.label),
          ...(x.variants ?? []).flatMap((v) => [v.label, v.help, v.link?.label]),
        ]),
      ].filter(Boolean) as string[];
      for (const k of texts) {
        expect(hasKey(k, 'fr'), `${m.id}: ${k} in fr`).toBe(true);
        expect(hasKey(k, 'en'), `${m.id}: ${k} in en`).toBe(true);
      }
      // What fields point at exists: the choices they depend on, what a button sets, the body sent, the hooks.
      const choice = (k: string) => f.fields.find((y) => y.key === k)?.type === 'choice';
      for (const x of f.fields) {
        if (x.show_when) expect(choice(x.show_when.field), `${m.id}.${x.key} show_when`).toBe(true);
        for (const v of x.variants ?? []) expect(choice(v.when.field), `${m.id}.${x.key} variant`).toBe(true);
        for (const o of x.options ?? [])
          for (const k of Object.keys(o.set ?? {})) expect(keys, `${m.id}: ${o.value} sets ${k}`).toContain(k);
        if (x.type === 'choice') expect(x.options?.length, `${m.id}.${x.key} options`).toBeGreaterThan(0);
        if (x.link?.hook) expect(Object.keys(linkHooks()), `${m.id}.${x.key}`).toContain(x.link.hook);
      }
      for (const spec of Object.values(f.submit?.body ?? {})) {
        const [field, transform] = spec.split('|');
        expect(keys, `${m.id} body ${spec}`).toContain(field);
        if (transform) expect(Object.keys(bodyTransforms()), `${m.id} body ${spec}`).toContain(transform);
      }
      for (const k of f.submit?.clear ?? []) expect(keys).toContain(k);
      for (const o of f.submit?.override ?? []) {
        expect(choice(o.when.field), `${m.id} override`).toBe(true);
        for (const k of Object.keys(o.body))
          expect(Object.keys(f.submit!.body ?? {}), `${m.id} override ${k}`).toContain(k);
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

  it('builds the body of a form from its values: without a `body`, every field goes under its own key', () => {
    const settings = MANIFESTS.calendar.settings!;
    expect(settings.submit).toMatchObject({ method: 'PATCH', path: '/api/v1/connectors/calendar/links/{id}/settings' });
    expect(formDefaults(settings)).toEqual({ include_past: true, title_filter: '', calendar: '', name: '' });
    expect(submitBody(settings, { include_past: false, title_filter: '  Opéra ', calendar: 'c', name: 'N' })).toEqual({
      include_past: false,
      title_filter: 'Opéra',
      calendar: 'c',
      name: 'N',
    });
  });

  it('starts a form empty, with its checkboxes at their default and its first button picked', () => {
    expect(formDefaults(MANIFESTS.lichess.form!)).toEqual({ username: '', token: '', lang: 'en', url: '' });
    // Picking a forge sets the instance it starts with; iCloud sets its fixed server.
    expect(formDefaults(MANIFESTS.forge.form!)).toEqual({ kind: 'github', instance: 'https://github.com', token: '' });
    expect(formDefaults(MANIFESTS.calendar.form!)).toEqual({
      service: 'icloud',
      server: '',
      username: '',
      password: '',
      url: '',
    });
  });

  it('keeps the forge kinds and their start instances the same as the code', () => {
    const kind = MANIFESTS.forge.form!.fields.find((f) => f.key === 'kind')!;
    expect(kind.options!.map((o) => o.value)).toEqual([...FORGE_KINDS]);
    for (const o of kind.options!) {
      expect(o.icon).toBe(FORGE_ICONS[o.value as ForgeKind]);
      expect(o.set?.instance).toBe(defaultInstance(o.value as ForgeKind));
    }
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

describe('secretForm', () => {
  const keys = (id: keyof typeof MANIFESTS, settings: Record<string, unknown>, stored: string[]) =>
    secretForm(MANIFESTS[id], settings, stored)?.fields.map((f) => f.key);

  it('has the secrets of the account, also when the server cannot open them any more', () => {
    const caldav = { server: 'https://dav.example.org/', username: 'alex' };
    expect(keys('calendar', caldav, ['password'])).toEqual(['password']);
    expect(keys('calendar', caldav, [])).toEqual(['password']);
    expect(keys('calendar', { service: 'link' }, [])).toEqual(['url']);
  });
});
