import { describe, expect, it } from 'vitest';
import { originLabels, originOf, originsOf } from './origin';

const kind = (k: string) =>
  ({ 'forge.kind.github': 'GitHub', 'forge.kind.gitlab': 'GitLab', 'forge.kind.forgejo': 'Forgejo' })[k] ?? k;
const commit = (extra: object) => ({
  source: JSON.stringify({ forge: 'a1', repo: 'r', sha: 'x', url: null, note: '', ...extra }),
});

describe('originOf', () => {
  it('names a forge account from its source', () => {
    expect(originOf(commit({ kind: 'github', host: 'github.com', login: 'alex' }), kind)).toEqual({
      key: 'forge:a1',
      icon: '🐙',
      label: 'GitHub · alex',
    });
    expect(originOf(commit({ kind: 'gitlab', host: 'git.corp.example', login: 'alex' }), kind)?.label).toBe(
      'git.corp.example · alex',
    );
  });
  it('still tells entries read before sources named their account', () => {
    expect(originOf(commit({}), kind)).toEqual({ key: 'forge:a1', icon: '🧑‍💻', label: '' });
  });
  it('prefers the name and icon the user chose for a source', () => {
    const look = (key: string) =>
      key === 'forge:a1'
        ? { icon: '🏡', label: 'Maison' }
        : key === 'cal:f1'
          ? { icon: '🎸', label: 'Concerts' }
          : undefined;
    expect(originOf(commit({ kind: 'github', host: 'github.com', login: 'alex' }), kind, look)).toEqual({
      key: 'forge:a1',
      icon: '🏡',
      label: 'Maison',
    });
    expect(originOf(commit({}), kind, look)).toEqual({ key: 'forge:a1', icon: '🏡', label: 'Maison' });
    const cal = (feed: string) => ({ source: JSON.stringify({ feed, cal: 'Perso', uid: 'u', note: null }) });
    expect(originOf(cal('f1'), kind, look)).toEqual({ key: 'cal:f1', icon: '🎸', label: 'Concerts' });
    // A source the user did not name keeps its own look, and typing by hand has none to change.
    expect(originOf(cal('f2'), kind, look)).toEqual({ key: 'cal:f2', icon: '📆', label: 'Perso' });
    expect(originOf({ source: null }, kind, () => ({ icon: 'x', label: 'y' })).key).toBe('hand');
  });
  it('tells Strava entries from other GPS tracks', () => {
    const s = (from?: string) => ({
      source: JSON.stringify({ trace: 'gpx', uid: 'u', h: '', ...(from ? { from } : {}) }),
    });
    expect(originOf(s('strava'), kind)).toMatchObject({ key: 'strava', icon: '🟧' });
    expect(originOf(s(), kind).key).toBe('trace');
  });
  it('shows every source of an entry the server merged', () => {
    const src = (also: unknown) => ({
      source: JSON.stringify({ trace: 'gpx', uid: 'u', h: '', from: 'strava', also }),
    });
    const o = originOf(src(['health']), kind);
    expect(o.key).toBe('strava');
    expect(o.icon).toBe('🟧❤️');
    expect(o.label).toMatch(/ \+ /);
    // Unknown kinds, the entry's own kind and a bad value change nothing.
    expect(originOf(src(['x', 'strava']), kind).icon).toBe('🟧');
    expect(originOf(src('health'), kind).icon).toBe('🟧');
    expect(originOf({ source: '{"also":["health"]}' }, kind).key).toBe('hand');
    expect(originOf(src(['health', 'health']), kind).icon).toBe('🟧❤️');
    // The look the user chose for a source still applies to each part of a merged badge.
    const look = (k: string) => (k === 'strava' ? { icon: '🏃', label: 'Sport' } : undefined);
    expect(originOf(src(['health']), kind, look)).toMatchObject({
      key: 'strava',
      icon: '🏃❤️',
      label: expect.stringMatching(/^Sport \+ /),
    });
    // A GPS track from a file, also found in Apple Health.
    expect(originOf({ source: JSON.stringify({ trace: 'gpx', uid: 'u', h: '', also: ['health'] }) }, kind).icon).toBe(
      '🗺️❤️',
    );
  });
  it('tells calendars and hand-typed entries', () => {
    const cal = { source: JSON.stringify({ feed: 'f1', cal: 'Perso', uid: 'u', note: null }) };
    expect(originOf(cal, kind)).toEqual({ key: 'cal:f1', icon: '📆', label: 'Perso' });
    expect(originOf({ source: null }, kind)?.key).toBe('hand');
  });
  it('keeps one key per linked calendar, also without a name', () => {
    const feed = { source: JSON.stringify({ feed: 'f2', uid: 'u', note: null }) };
    expect(originOf(feed, kind)).toMatchObject({ key: 'cal:f2', icon: '📆' });
  });
});

describe('originOf, Apple Health', () => {
  it('tells entries that come from the Health app, not mistaken for a calendar', () => {
    const o = originOf({ source: JSON.stringify({ health: 'bp', uid: 'u', h: 'x' }) }, kind);
    expect(o).toEqual({ key: 'health', icon: '❤️', label: 'Apple Health' });
  });
});

describe('originLabels', () => {
  it('lists each origin once, leaving hand-typed entries out', () => {
    const health = JSON.stringify({ health: 'bp', uid: 'u', h: 'x' });
    expect(originLabels([{ source: null }, { source: health }, { source: health }], kind)).toEqual(['Apple Health']);
    expect(originLabels([{ source: null }], kind)).toEqual([]);
  });
});

describe('originsOf', () => {
  const kind = (k: string) => k;
  it('gives one origin per source that saw the entry, hand-typed ones included', () => {
    expect(originsOf({ source: null }, kind).map((o) => o.key)).toEqual(['hand']);
    const both = { source: JSON.stringify({ trace: 'gpx', uid: 'u', h: '', from: 'strava', also: ['health'] }) };
    expect(originsOf(both, kind).map((o) => o.icon)).toEqual(['🟧', '❤️']);
  });
  it('keeps the default of the part of a look the user left empty', () => {
    const e = { source: JSON.stringify({ health: 'steps', uid: 'u', h: '' }) };
    expect(originsOf(e, kind, () => ({ icon: '💗', label: '' }))).toEqual([
      { key: 'health', icon: '💗', label: expect.any(String) },
    ]);
    expect(originsOf(e, kind, () => ({ icon: '💗', label: '' }))[0].label).not.toBe('');
  });
});

describe("origins read from the connectors' manifests", () => {
  const kind = (k: string) => k;
  it('names every fixed source from its manifest', () => {
    expect(originOf({ source: JSON.stringify({ health: 'w', uid: 'u', h: '' }) }, kind)).toMatchObject({
      key: 'health',
      icon: '❤️',
    });
    expect(originOf({ source: JSON.stringify({ lichess: 'game', uid: 'u' }) }, kind)).toMatchObject({
      key: 'lichess',
      icon: '♟️',
    });
  });
  it('ignores a source in `also` that cannot be merged, or that does not exist', () => {
    const e = {
      source: JSON.stringify({
        trace: 'fit',
        uid: 'strava:1',
        from: 'strava',
        h: '',
        also: ['health', 'lichess', 'nope', 3],
      }),
    };
    expect(originsOf(e, kind).map((o) => o.key)).toEqual(['strava', 'health']);
  });
  it('adds the sources of the entries linked to it, each once', () => {
    const src = (o: object) => JSON.stringify(o);
    const strava = src({ trace: 'fit', uid: 'strava:1', from: 'strava', h: '', also: ['health'] });
    const e = { source: commit({}).source, folded_sources: [strava, strava, null] };
    expect(originsOf(e, kind).map((o) => o.key)).toEqual(['forge:a1', 'strava', 'health', 'hand']);
    // A source without a name leaves no dangling « + » in the joined label.
    expect(
      originOf({ source: commit({ kind: 'github', login: 'alex' }).source, folded_sources: [null] }, kind).label,
    ).toBe('forge.kind.github · alex');
  });
  it('keeps a calendar event without a readable calendar as typed by hand', () => {
    expect(originOf({ source: JSON.stringify({ uid: 'u', feed: 5 }) }, kind).key).toBe('hand');
  });
  it('does not trust a source whose values have the wrong type', () => {
    for (const odd of [
      { trace: 5, uid: 'u' },
      { trace: 'gpx' },
      { lichess: 'x', uid: 'u' },
      { lichess: 'game' },
      { sha: 1, forge: 2 },
    ]) {
      expect(originOf({ source: JSON.stringify(odd) }, kind).key, JSON.stringify(odd)).toBe('hand');
    }
    // A number under `health` does not make a calendar event a health sample, nor hide it.
    expect(originOf({ source: JSON.stringify({ health: 5, uid: 'u', cal: 'x' }) }, kind).key).toBe('cal:x');
  });
  it('picks the same source as before when a malformed one fits several', () => {
    expect(originOf({ source: JSON.stringify({ uid: 'u', feed: 'f', cal: 'c', trace: 'gpx' }) }, kind).key).toBe(
      'trace',
    );
    expect(originOf({ source: JSON.stringify({ lichess: 'game', trace: 'gpx', uid: 'u' }) }, kind).key).toBe('trace');
  });
});
