import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '../../test/db';
import type { Api } from './api';
import { globPattern } from './search';
import type { TileInput } from '../types';

const tile = (name: string): TileInput => ({
  name,
  icon: null,
  color: null,
  polarity: 'neutral',
  display_mode: 'abstinence',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
});

let api: Api;
let concerts: string;
let rides: string;
beforeEach(async () => {
  api = await resetDb();
  concerts = api.saveTile(tile('Concerts'), []).id;
  rides = api.saveTile(tile('Vélo'), []).id;
});
const add = (tile_id: string, note: string | null, day: string) =>
  api.saveEvent({ tile_id, note, occurred_at: `${day}T12:00:00.000Z` });
const notes = (query: string, limit = 20) => api.searchEvents(query, limit).events.map((e) => e.note);

describe('searching events', () => {
  it('finds a note whatever its case and accents, newest first, across tiles', () => {
    add(concerts, 'Muse à Bercy', '2025-01-01');
    add(rides, 'Forêt de Fontainebleau', '2025-02-01');
    add(rides, 'Boucle par la FORET', '2025-03-01');
    add(concerts, null, '2025-04-01');
    expect(notes('foret')).toEqual(['Boucle par la FORET', 'Forêt de Fontainebleau']);
    expect(notes('mûsé')).toEqual(['Muse à Bercy']);
    expect(notes('nothing')).toEqual([]);
  });

  it('takes the other words from the tile name, but not all of them', () => {
    add(concerts, 'Muse', '2025-01-01');
    add(rides, 'Muse dans le casque', '2025-02-01');
    expect(notes('concert muse')).toEqual(['Muse']);
    expect(notes('velo muse')).toEqual(['Muse dans le casque']);
    expect(notes('concerts')).toEqual([]);
  });

  it('asks for two letters, and reads wildcards as text', () => {
    add(concerts, 'a[1]*?', '2025-01-01');
    add(concerts, 'abc', '2025-02-01');
    expect(notes('a')).toEqual([]);
    expect(notes('[1]*?')).toEqual(['a[1]*?']);
    expect(globPattern('e1')).toBe('*[eEéÉèÈêÊëË]1*');
  });

  it('leaves out what is deleted and tells when there are older matches', () => {
    const gone = add(concerts, 'Muse 0', '2025-01-01');
    for (let i = 1; i <= 3; i++) add(concerts, `Muse ${i}`, `2025-01-0${i + 1}`);
    api.deleteEvent(gone.id);
    expect(api.searchEvents('muse', 2)).toMatchObject({ more: true });
    expect(notes('muse', 3)).toEqual(['Muse 3', 'Muse 2', 'Muse 1']);
    expect(api.searchEvents('muse', 3).more).toBe(false);
    api.deleteTile(concerts);
    expect(notes('muse')).toEqual([]);
  });

  it('finds a fact seen twice once, as its primary entry', () => {
    const run = add(rides, 'Morning ride', '2025-01-01');
    const other = add(rides, 'Sortie du matin', '2025-01-01');
    api.linkEvents(run.id, other.id);
    expect(api.searchEvents('matin', 20).events.map((e) => e.id)).toEqual([run.id]);
    expect(api.searchEvents('ri', 20).events.map((e) => e.id)).toEqual([run.id]);
  });

  it('still offers older matches when one fact was seen by many sources', () => {
    const old = add(rides, 'ride old', '2024-01-01');
    const first = add(rides, 'ride', '2025-01-01');
    for (let i = 0; i < 3; i++) api.linkEvents(first.id, add(rides, `ride ${i}`, '2025-01-01').id);
    const page = api.searchEvents('ride', 1);
    expect(page.events.map((e) => e.id)).toEqual([first.id]);
    expect(page.more).toBe(true);
    expect(api.searchEvents('ride', 10).events.map((e) => e.id)).toContain(old.id);
  });
});
