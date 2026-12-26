import { describe, expect, it } from 'vitest';
import { t } from '../i18n/index.svelte';
import { Store } from '../db/store';
import { memorySql } from '../../test/sqlite';
import { parseDisplay } from '../domain/display';
import { GAME_SLOTS, PUZZLE_SLOTS } from '../../../../connectors/lichess/app/io';
import { MANIFESTS, type Stream } from './manifest';
import { blankTile, makeTile, streamByKey, streamOf, streamOfLink } from './streams';

const steam = MANIFESTS.steam;

async function maker() {
  const store = new Store(await memorySql());
  return {
    store,
    db: {
      saveTile: async (input: never, fields: never) => store.saveTile(input, fields),
      listFields: async (id: string) => store.listFields(id),
    },
  };
}

describe('streams of a connector', () => {
  it('are found by key', () => {
    expect(streamByKey(steam, 'playtime')?.settings).toEqual({ what: 'playtime' });
    expect(streamByKey(steam, 'nope')).toBeUndefined();
  });

  it('the stream a link feeds follows the settings it was made with', () => {
    expect(streamOf(steam, { what: 'playtime', filter: '' })?.key).toBe('playtime');
    expect(streamOf(steam, { what: 'achievements' })?.key).toBe('achievements');
    // Nothing says which: the first one.
    expect(streamOf(steam, {})?.key).toBe('achievements');
    expect(streamOfLink(steam, { what: 'playtime' })?.key).toBe('playtime');
    expect(streamOfLink(steam, { what: 'other' })).toBeUndefined();
    expect(streamOf({ ...steam, streams: undefined }, {})).toBeUndefined();
  });

  it('files the tiles of a source under its tag', () => {
    expect(steam.streams?.map((x) => x.group)).toEqual(['Steam', 'Steam']);
    expect(t(steam.origin as never)).toBe('Steam');
  });

  it('names the tile after the account when one is given', async () => {
    const { store, db } = await maker();
    const made = await makeTile(streamByKey(steam, 'playtime')!, db, 'framagit.org');
    expect(store.getTile(made.id)?.name).toBe('Steam playtime · framagit.org');
  });

  it('makes a tile that keeps periods when the stream says so', async () => {
    const { store, db } = await maker();
    const night = await makeTile(streamByKey(MANIFESTS.garmin, 'sleep')!, db);
    expect(store.getTile(night.id)).toMatchObject({ span: 1, manual: 0 });
    expect(night.fields.map((f) => f.unit)).toEqual(['min']);
    const steps = await makeTile(streamByKey(MANIFESTS.garmin, 'steps')!, db);
    expect(store.getTile(steps.id)?.span).toBeNull();
  });

  it('make the tile, with its measures and what the tile shows', async () => {
    const { store, db } = await maker();
    const plain = await makeTile(streamByKey(steam, 'playtime')!, db);
    const tr = store.getTile(plain.id)!;
    expect(tr).toMatchObject({ name: 'Steam playtime', icon: '⏱️', manual: 0, display: null });
    expect(plain.fields.map((f) => [f.name, f.unit])).toEqual([['Time played', 'min']]);

    const stream: Stream = {
      key: 'x',
      name: 'steam.new.minutes',
      icon: '♟️',
      group: 'Games',
      fields: [{ name: 'steam.new.minutes', unit: 'min' }],
      display: { field: 0, agg: 'avg', period: 'month' },
    };
    const shown = await makeTile(stream, db);
    const made = store.getTile(shown.id)!;
    expect(made.grp).toBe('Games');
    expect(parseDisplay(made.display)).toMatchObject({ kind: 'measure', field: shown.fields[0].id, agg: 'avg' });
  });

  it('are declared by Lichess with the measures its reader fills', () => {
    const l = MANIFESTS.lichess.streams!;
    expect(l.map((s) => s.key)).toEqual(['games', 'puzzles']);
    expect(l[0].fields.map((f) => f.name.split('.').pop())).toEqual(GAME_SLOTS.map((s) => s.id));
    expect(l[1].fields.map((f) => f.name.split('.').pop())).toEqual(PUZZLE_SLOTS.map((s) => s.id));
    expect(l[0].fields.map((f) => f.unit ?? null)).toEqual(GAME_SLOTS.map((s) => s.unit));
  });
});

describe('blankTile', () => {
  it('is a plain frequency tile with a name, an icon and a group', () => {
    expect(blankTile('Runs', '🗺️', 'sport')).toMatchObject({
      name: 'Runs',
      icon: '🗺️',
      display_mode: 'frequency',
      grp: 'sport',
      goal_kind: null,
    });
    expect(blankTile('x', 'y').grp).toBeNull();
  });
});
