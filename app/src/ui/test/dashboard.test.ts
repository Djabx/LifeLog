import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { tagsOf } from '../../lib/domain/tags';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import { sync } from '../../lib/sync/sync.svelte';
import type { TileInput } from '../../lib/types';
import { events, rawApi } from '../../test/db';

const base: TileInput = {
  name: '',
  icon: '🚬',
  color: null,
  polarity: 'bad',
  display_mode: 'abstinence',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};
const HOUR = 3_600_000;

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
  vi.stubGlobal('confirm', () => true);
});

afterEach(() => {
  vi.useRealTimers();
});

const menu = (name: string) => screen.getByRole('button', { name: `More options for ${name}` });

describe('home screen', () => {
  it('filters the tiles by group chip, and remembers the choice', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    // jsdom has no Web Animations (the tiles glide into place when the filter changes).
    Object.assign(Element.prototype, {
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }),
    });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', grp: 'Health' }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', grp: 'Health' }, []);
    });
    const health = await screen.findByRole('button', { name: /^Health/ });
    expect(screen.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Cigarette')).toBeInTheDocument();
    await user.click(health);
    expect(screen.queryByText('Cigarette')).not.toBeInTheDocument();
    expect(screen.getByText('Steps')).toBeInTheDocument();
    expect(localStorage.getItem('lifelog.homeGroup')).toBe('Health');
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.getByText('Cigarette')).toBeInTheDocument();
    expect(localStorage.getItem('lifelog.homeGroup')).toBe('\u0001all');
  });

  it('sorts a list A to Z by default and remembers a sort chosen per chip', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
    localStorage.removeItem('lifelog.homeSorts');
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Zumba', pinned: 1 }, []);
      void api.saveTile({ ...base, name: 'Aikido', polarity: 'neutral', grp: 'Sport' }, []);
      void api.saveTile({ ...base, name: 'Boxe', polarity: 'neutral', grp: 'Sport' }, []);
    });
    await user.click(await screen.findByRole('button', { name: /^All/ }));
    const names = () =>
      within(screen.getByRole('region', { name: 'List' }))
        .getAllByText(/^(Aikido|Boxe|Zumba)$/)
        .map((e) => e.textContent);
    expect(names()).toEqual(['Aikido', 'Boxe', 'Zumba']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'manual');
    expect(names()).toEqual(['Zumba', 'Aikido', 'Boxe']);
    expect(JSON.parse(localStorage.getItem('lifelog.homeSorts')!)).toEqual({ '\u0001all': 'manual' });
  });

  it('opens on Favorites when something is pinned, lists them as tiles, and keeps All as the full list', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
    Object.assign(Element.prototype, {
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }),
    });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTile({ ...base, name: 'Coffee', polarity: 'neutral', grp: 'Drinks' }, []);
    });
    const fav = await screen.findByRole('button', { name: /Favorites/ });
    expect(fav).toHaveAttribute('aria-pressed', 'true');
    const chips = screen
      .getAllByRole('button', { name: /Favorites|^Drinks|^All/ })
      .map((b) => b.textContent!.replace(/[^A-Za-z]/g, ''));
    expect(chips).toEqual(['Favorites', 'Drinks', 'All']);
    expect(screen.getByText('Cigarette')).toBeInTheDocument();
    expect(screen.queryByText('Coffee')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'List' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^All/ }));
    const list = screen.getByRole('region', { name: 'List' });
    expect(within(list).getByText('Cigarette')).toBeInTheDocument();
    expect(within(list).getByText('Coffee')).toBeInTheDocument();
    expect(localStorage.getItem('lifelog.homeGroup')).toBe('\u0001all');
  });

  it('adds a No tag chip only when groups exist and some tile has none', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Coffee', polarity: 'neutral', grp: 'Drinks' }, []);
      void api.saveTile({ ...base, name: 'Water', polarity: 'neutral', pinned: 1 }, []);
    });
    const chip = await screen.findByRole('button', { name: /^No tag/ });
    await user.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Cigarette')).toBeInTheDocument();
    expect(screen.queryByText('Coffee')).not.toBeInTheDocument();
    expect(screen.queryByText('Water')).not.toBeInTheDocument();
    expect(localStorage.getItem('lifelog.homeGroup')).toBe('\u0001ungrouped');
  });

  it('has no No tag chip without any group', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
    });
    await screen.findByText('Cigarette');
    expect(screen.queryByRole('button', { name: /No tag/ })).not.toBeInTheDocument();
  });

  it('lists everything under All, with a +1 on rows you type into', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTile({ ...base, name: 'Coffee', polarity: 'neutral' }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
    });
    await user.click(await screen.findByRole('button', { name: /^All/ }));
    const list = await screen.findByRole('region', { name: 'List' });
    expect(within(list).getByText('Coffee')).toBeInTheDocument();
    expect(within(list).getByText('Steps')).toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: /^Log|^\+1/ })).toHaveLength(2);
    await user.click(within(list).getByRole('button', { name: /\+1 Coffee/ }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    await user.click(within(list).getByRole('button', { name: 'Steps' }));
    await waitFor(() => expect(m.router.route.name).toBe('tile'));
  });

  it('refreshes the tile summaries on their own, for what changes with time', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Coffee', polarity: 'neutral' }, []);
    });
    await screen.findByText('Coffee');
    const id = m.app.tiles[0].id;
    expect(m.app.summaries.get(id)!.stats.count).toBe(0);
    // Changed behind the screens' back (no refresh signal): only the periodic call sees it.
    (await rawApi()).saveEvent({ tile_id: id });
    expect(m.app.summaries.get(id)!.stats.count).toBe(0);
    await m.refreshSummaries();
    expect(m.app.summaries.get(id)!.stats.count).toBe(1);
  });

  it('sorts the Organize list for the view only, and keeps that order on request', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Zumba' }, []);
      void api.saveTile({ ...base, name: 'Aikido' }, []);
      void api.saveTile({ ...base, name: 'Boxe' }, []);
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    const names = () =>
      screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-label')!.replace('Select ', ''));
    expect(names()).toEqual(['Zumba', 'Aikido', 'Boxe']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'name');
    expect(names()).toEqual(['Aikido', 'Boxe', 'Zumba']);
    // View only: the stored order is untouched, and moving is off.
    expect(m.app.tiles.map((tr) => tr.name)).toEqual(['Zumba', 'Aikido', 'Boxe']);
    expect(screen.getByRole('button', { name: 'Move Boxe up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Keep this order' }));
    await waitFor(() => expect(m.app.tiles.map((tr) => tr.name)).toEqual(['Aikido', 'Boxe', 'Zumba']));
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('manual');
    expect(screen.queryByRole('button', { name: 'Keep this order' })).not.toBeInTheDocument();
  });

  it('exports only the ticked tiles, in the chosen format', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const exp = await import('../../lib/io/export');
    const spy = vi.spyOn(exp, 'exportAs').mockResolvedValue();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral' }, []);
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Steps' }));
    await user.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /Export/ }));
    await user.click(await screen.findByRole('button', { name: 'JSON' }));
    const steps = m.app.tiles.find((tr) => tr.name === 'Steps')!;
    await waitFor(() => expect(spy).toHaveBeenCalledWith('json', [steps.id]));
    spy.mockRestore();
  });

  it('shows the source icon on a source chip and ticks all its tiles from Organize', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0, grp: 'Apple Health' }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', manual: 0, grp: 'Apple Health' }, []);
      void api.saveTile({ ...base, name: 'Coffee', polarity: 'neutral', grp: 'Drinks' }, []);
    });
    const chip = await screen.findByRole('button', { name: /Apple Health/ });
    expect(chip.textContent).toContain('❤️');
    expect(screen.getByRole('button', { name: /^Drinks/ }).textContent).not.toMatch(/❤️/);
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    const quick = within(screen.getByRole('navigation', { name: 'Tick all the tiles of a chip' }));
    await user.click(quick.getByRole('button', { name: /Apple Health/ }));
    expect(screen.getByRole('checkbox', { name: 'Select Steps' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Weight' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Coffee' })).not.toBeChecked();
    // Chips add up; None clears everything.
    await user.click(quick.getByRole('button', { name: /^Drinks/ }));
    expect(screen.getByRole('checkbox', { name: 'Select Coffee' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'None' }));
    expect(screen.getByRole('checkbox', { name: 'Select Steps' })).not.toBeChecked();
  });

  it('ticks several tiles in Organize and sends them to the trash, with undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    // All / None, over every tile (pinned ones included).
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(within(screen.getByRole('toolbar')).getByText('3 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'None' }));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select Cigarette' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Steps' }));
    const bar = screen.getByRole('toolbar');
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();
    // Declining the confirmation keeps everything.
    vi.stubGlobal('confirm', () => false);
    await user.click(within(bar).getByRole('button', { name: /Trash/ }));
    expect(m.app.tiles).toHaveLength(3);
    vi.stubGlobal('confirm', () => true);
    await user.click(within(bar).getByRole('button', { name: /Trash/ }));
    // The bar says it is working and ignores taps until the batch is done.
    expect(within(bar).getByRole('status')).toHaveTextContent('Working on 2 tile(s)');
    expect(within(bar).getByRole('button', { name: /Trash/ })).toBeDisabled();
    await waitFor(() => expect(m.app.tiles.map((tr) => tr.name)).toEqual(['Weight']));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.tiles).toHaveLength(3));
    // Done leaves the mode and forgets the ticks.
    await user.click(screen.getByRole('checkbox', { name: 'Select Weight' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('tags the ticked tiles with several tags at once, with three states and undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    Object.assign(Element.prototype, {
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }),
    });
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette', pinned: 1, tagList: ['Habits', 'Health'] }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0, grp: 'Habits' }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
      void api.createTag('Daily');
    });
    const tagsOfName = (n: string) => tagsOf(m.app.tiles.find((tr) => tr.name === n)!);
    const tick = async (...names: string[]) => {
      for (const n of names) await user.click(screen.getByRole('checkbox', { name: `Select ${n}` }));
    };
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await tick('Cigarette', 'Steps', 'Weight');
    await user.click(screen.getByRole('button', { name: /Tag$/ }));
    let dlg = await screen.findByRole('dialog');
    // Habits is on 2 of the 3 tiles: a mixed box; Health on 1 of 3.
    expect(within(dlg).getByRole('checkbox', { name: /Habits/ })).toHaveAttribute('aria-checked', 'mixed');
    await user.click(within(dlg).getByRole('checkbox', { name: /Habits/ }));
    expect(within(dlg).getByRole('checkbox', { name: /Habits/ })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(dlg).getByRole('checkbox', { name: /Health/ }));
    await user.click(within(dlg).getByRole('checkbox', { name: /Health/ })); // all, then none
    expect(within(dlg).queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(within(dlg).getByRole('checkbox', { name: /Daily/ }));
    await user.click(within(dlg).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(tagsOfName('Weight')).toEqual(['Daily', 'Habits']));
    expect(tagsOfName('Cigarette')).toEqual(['Habits', 'Daily']);
    expect(tagsOfName('Steps')).toEqual(['Habits', 'Daily']);
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(tagsOfName('Weight')).toEqual([]));
    expect(tagsOfName('Cigarette')).toEqual(['Habits', 'Health']);
    // Applying without any change writes nothing.
    await tick('Weight');
    await user.click(screen.getByRole('button', { name: /Tag$/ }));
    dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByRole('button', { name: 'Apply' }));
    expect(tagsOfName('Weight')).toEqual([]);
  });

  it('shows a tile under each of its tags', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Run', tagList: ['Sport', 'Health'] }, []);
      void api.saveTile({ ...base, name: 'Bike', tagList: ['Sport'] }, []);
    });
    await user.click(await screen.findByRole('button', { name: /^Health/ }));
    expect(screen.getByText('Run')).toBeInTheDocument();
    expect(screen.queryByText('Bike')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Sport/ }));
    expect(screen.getByText('Run')).toBeInTheDocument();
    expect(screen.getByText('Bike')).toBeInTheDocument();
  });

  it('pins, unpins and archives the ticked tiles, with undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
    });
    const tr = (n: string) => m.app.tiles.find((x) => x.name === n);
    const tick = async (...names: string[]) => {
      for (const n of names) await user.click(screen.getByRole('checkbox', { name: `Select ${n}` }));
    };
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await tick('Steps', 'Weight');
    await user.click(screen.getByRole('button', { name: /Pin$/ }));
    await waitFor(() => expect([tr('Steps')?.pinned, tr('Weight')?.pinned]).toEqual([1, 1]));
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(0)!);
    await waitFor(() => expect(tr('Steps')?.pinned ?? null).toBeNull());
    // Cigarette is pinned: the button says Unpin once every ticked one is.
    await tick('Cigarette');
    expect(screen.getByRole('button', { name: /Unpin$/ })).toBeInTheDocument();
    await tick('Cigarette', 'Steps');
    await user.click(screen.getByRole('button', { name: /Archive$/ }));
    await waitFor(() => expect(tr('Steps')).toBeUndefined());
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(0)!);
    await waitFor(() => expect(tr('Steps')).toBeDefined());
  });

  it('merges the ticked tiles into one, moving their entries, and undoes it', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', async (api) => {
      const walk = await api.saveTile({ ...base, name: 'Walk', polarity: 'neutral', manual: 0 }, [
        { name: 'Distance', unit: 'km' },
      ]);
      const hike = await api.saveTile({ ...base, name: 'Hike', polarity: 'neutral', manual: 0 }, [
        { name: 'Distance', unit: 'm' },
        { name: 'Energy', unit: 'kcal' },
      ]);
      const hf = await api.listFields(hike.id);
      await api.saveEvent({
        tile_id: hike.id,
        occurred_at: '2026-01-02T10:00:00Z',
        measures: { [hf[0].id]: 12, [hf[1].id]: 900 },
      });
      await api.saveEvent({ tile_id: walk.id, occurred_at: '2026-01-01T10:00:00Z' });
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Walk' }));
    expect(screen.queryByRole('button', { name: /Merge$/ })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Select Hike' }));
    await user.click(screen.getByRole('button', { name: /Merge$/ }));
    const dlg = await screen.findByRole('dialog');
    expect(await within(dlg).findByText('1 events moved')).toBeInTheDocument();
    expect(within(dlg).getByRole('note')).toHaveTextContent('Converted automatically: m → km');
    await user.click(within(dlg).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(m.app.tiles.find((x) => x.name === 'Hike')).toBeUndefined());
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(0)!);
    await waitFor(() => expect(m.app.tiles.find((x) => x.name === 'Hike')).toBeDefined());
  });

  it('asks the server to carry the sources of merged tiles over, and says what could not follow', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const server = new FakeServer();
    server.install();
    const asked: unknown[] = [];
    const unmerged: unknown[] = [];
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname !== '/api/v1/tiles/merge-links' || method !== 'POST') return undefined;
      asked.push(body);
      return new Response(
        JSON.stringify({
          moved: 2,
          duplicates: 0,
          skipped: 1,
          moves: [{ table: 'connector_link', col: 'tile_id', id: 'f1', from: 'x' }],
        }),
        {
          headers: { 'content-type': 'application/json' },
        },
      );
    });
    const user = userEvent.setup();
    const m = await loadApp('#/', async (api) => {
      await api.saveTile({ ...base, name: 'Walk', polarity: 'neutral', manual: 0 }, []);
      await api.saveTile({ ...base, name: 'Hike', polarity: 'neutral', manual: 0 }, []);
      api.setSyncState({ cursor: 0, pushedHlc: '', lastSyncAt: null, userId: 'u1' });
    });
    sync.mode = 'server';
    sync.user = { id: 'u1', display_name: 'Alex' };
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Walk' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Hike' }));
    await user.click(screen.getByRole('button', { name: /Merge$/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(asked).toHaveLength(1));
    const body = asked[0] as { target: string; sources: string[] };
    expect(m.app.tiles.map((x) => x.id)).toContain(body.target);
    expect(body.sources).toHaveLength(1);
    expect(body.sources).not.toContain(body.target);
    expect(await screen.findByText(/could not follow/)).toBeInTheDocument();
    // Undoing the merge puts the sources back too.
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname !== '/api/v1/tiles/unmerge-links' || method !== 'POST') return undefined;
      unmerged.push(body);
      return new Response(JSON.stringify({ back: 1 }), { headers: { 'content-type': 'application/json' } });
    });
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(0)!);
    await waitFor(() => expect(unmerged).toHaveLength(1));
    expect(unmerged[0]).toMatchObject({
      target: body.target,
      moves: [{ table: 'connector_link', col: 'tile_id', id: 'f1', from: 'x' }],
    });
    sync.mode = 'solo';
    sync.user = null;
  });

  it('carries the sources over at the next sync when the server cannot be reached', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const server = new FakeServer();
    server.install();
    const user = userEvent.setup();
    await loadApp('#/', async (api) => {
      await api.saveTile({ ...base, name: 'Walk', polarity: 'neutral', manual: 0 }, []);
      await api.saveTile({ ...base, name: 'Hike', polarity: 'neutral', manual: 0 }, []);
      api.setSyncState({ cursor: 0, pushedHlc: '', lastSyncAt: null, userId: 'u1' });
    });
    sync.mode = 'server';
    sync.user = { id: 'u1', display_name: 'Alex' };
    let down = true;
    server.handlers.push(({ url }) => {
      if (url.pathname === '/api/v1/tiles/merge-links')
        return new Response(JSON.stringify({ moved: 1, duplicates: 0, skipped: 0, moves: [] }));
      return down && url.pathname === '/api/v1/changes' ? new Response('', { status: 503 }) : undefined;
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Walk' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Hike' }));
    await user.click(screen.getByRole('button', { name: /Merge$/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Merge' }));
    expect(await screen.findByText(/will follow at the next sync/)).toBeInTheDocument();
    expect(server.calls.some((c) => c.includes('merge-links'))).toBe(false);
    down = false;
    const { syncNow } = await import('../../lib/sync/client');
    await syncNow();
    expect(server.calls.filter((c) => c.includes('merge-links'))).toHaveLength(1);
    sync.mode = 'solo';
    sync.user = null;
  });

  it('does not call the server to carry sources over when there is none', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const server = new FakeServer();
    server.install();
    const user = userEvent.setup();
    await loadApp('#/', async (api) => {
      await api.saveTile({ ...base, name: 'Walk', polarity: 'neutral', manual: 0 }, []);
      await api.saveTile({ ...base, name: 'Hike', polarity: 'neutral', manual: 0 }, []);
    });
    await user.click(await screen.findByRole('button', { name: 'Organize tiles' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Walk' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Hike' }));
    await user.click(screen.getByRole('button', { name: /Merge$/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Merge' }));
    await screen.findByText(/events merged/);
    expect(server.calls.some((c) => c.includes('merge-links'))).toBe(false);
  });

  it('lists an external-only group by default, and switches to tiles', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
    Object.assign(Element.prototype, {
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }),
    });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0, grp: 'Health' }, []);
    });
    await user.click(await screen.findByRole('button', { name: /^Health/ }));
    expect(screen.getByRole('region', { name: 'List' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Tiles/ }));
    expect(screen.queryByRole('region', { name: 'List' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('lifelog.homeModes')!)).toEqual({ Health: 'tiles' });
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('docks the New tile button in the page flow, not fixed to the viewport', async () => {
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
    });
    const button = await screen.findByRole('button', { name: /New tile/ });
    // Sticky dock inside the page: a fixed button was left mid-screen on iOS after a reload.
    expect(button.closest('.page')).not.toBeNull();
    expect(button.parentElement).toHaveClass('fabdock');
    // The page fills the screen as a column, so the dock sits at the bottom even with a single tile.
    expect(button.closest('.page')).toHaveClass('home');
    expect(button.parentElement?.parentElement).toBe(button.closest('.page'));
  });

  it('shows no chips without groups, and no menu on tiles fed by external data', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
    });
    await screen.findByText('Steps');
    expect(screen.queryByRole('navigation', { name: 'Group' })).not.toBeInTheDocument();
    expect(menu('Cigarette')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More options for Steps' })).not.toBeInTheDocument();
  });

  it('welcomes a new user with the examples', async () => {
    const user = userEvent.setup();
    const m = await loadApp();
    const run = await screen.findByRole('button', { name: /Run$/ });
    await user.click(run);
    await waitFor(() => expect(m.router.route).toEqual({ name: 'new', template: 'run' }));
  });

  it('fills the app with demo data', async () => {
    const user = userEvent.setup();
    const m = await loadApp();
    await user.click(await screen.findByRole('button', { name: /Try with demo data/ }));
    await waitFor(() => expect(m.app.tiles).toHaveLength(7));
    expect((await events()).length).toBeGreaterThan(500);
    // Measures land on their fields.
    const run = m.app.tiles.find((t) => t.icon === '🏃')!;
    const fields = m.app.fields.filter((f) => f.tile_id === run.id).map((f) => f.id);
    const ev = (await events()).find((e) => e.tile_id === run.id)!;
    expect(Object.keys(ev.measures!).sort()).toEqual([...fields].sort());
    expect(await screen.findByText('Demo data loaded')).toBeInTheDocument();
    expect(screen.queryByText(/Achievement unlocked!/)).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Meditation (demo)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Demo/ })).toBeInTheDocument();
  });

  it('does not offer demo data once signed in to a server', async () => {
    const m = await loadApp();
    await screen.findByRole('button', { name: /Run$/ });
    m.sync.user = { id: 'u', display_name: null };
    await waitFor(() => expect(screen.queryByRole('button', { name: /Try with demo data/ })).not.toBeInTheDocument());
  });

  it('hides the +1 button on tiles and rows when the tile asks for it', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', hide_log: 1 }, []);
    });
    expect(await screen.findByRole('button', { name: '+1 Cigarette' })).toBeInTheDocument();
    expect(screen.getByText('Weight')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+1 Weight' })).not.toBeInTheDocument();
  });

  it('hides the +1 button on list rows too', async () => {
    localStorage.setItem('lifelog.homeGroup', '\u0001all');
    localStorage.setItem('lifelog.homeModes', JSON.stringify({ '\u0001all': 'list' }));
    await loadApp('#/', (api) => {
      void api.saveTile({ ...base, name: 'Cigarette' }, []);
      void api.saveTile({ ...base, name: 'Weight', polarity: 'neutral', hide_log: 1 }, []);
    });
    await screen.findByRole('region', { name: 'List' });
    expect(
      within(screen.getByRole('region', { name: 'List' })).queryByRole('button', { name: /\+1 Weight/ }),
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'List' })).getByRole('button', { name: /\+1 Cigarette/ }),
    ).toBeInTheDocument();
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
  });

  it('logs an event with +1 and undoes it', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await user.click(await screen.findByRole('button', { name: '+1 Cigarette' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect(await screen.findByText('Cigarette: logged')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect(await events()).toHaveLength(0));
  });

  it('asks for the measures of a tile that has some', async () => {
    const user = userEvent.setup();
    const m = await loadApp(
      '#/',
      (api) =>
        void api.saveTile({ ...base, name: 'Run', icon: '🏃', polarity: 'good', display_mode: 'frequency' }, [
          { name: 'Distance', unit: 'km' },
        ]),
    );
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: /Distance/ });
    await user.type(input, '5,5');
    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'easy');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect(Object.values((await events())[0].measures!)).toEqual([5.5]);
    expect((await events())[0].note).toBe('easy');
  });

  it('refuses a measure that is not a number', async () => {
    const user = userEvent.setup();
    const m = await loadApp(
      '#/',
      (api) => void api.saveTile({ ...base, name: 'Run' }, [{ name: 'Distance', unit: 'km' }]),
    );
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Distance/ }), 'far');
    await fireEvent.submit(dialog.querySelector('form')!);
    expect(await screen.findByText('Enter a number, for example 12 or 12.5')).toBeInTheDocument();
    expect(await events()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('logs an earlier event from the menu', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Earlier/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Yesterday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    const ago = Date.now() - Date.parse((await events())[0].occurred_at);
    expect(ago).toBeGreaterThan(23 * HOUR);
  });

  it('logs now from the menu', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Now/ }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
  });

  it('plans an event, then shows the countdown', async () => {
    const user = userEvent.setup();
    // Late evening: the default plan must still be tomorrow, not the day after.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 4, 23, 3).getTime() });
    const m = await loadApp(
      '#/',
      (api) =>
        void api.saveTile({ ...base, name: 'Concert', icon: '🎸', polarity: 'good', display_mode: 'frequency' }, []),
    );
    await screen.findByRole('button', { name: '+1 Concert' });
    await user.click(menu('Concert'));
    await user.click(screen.getByRole('menuitem', { name: /Plan/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Plan');
    await user.click(within(dialog).getByRole('button', { name: 'Plan' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect(Date.parse((await events())[0].occurred_at)).toBeGreaterThan(Date.now());
    expect(await screen.findByText(/Concert: planned/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Concert' })).toHaveTextContent('tomorrow');
  });

  it('changes what the tile shows, and undoes it', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    const radios = screen.getAllByRole('radio', { hidden: true });
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    await user.click(radios.find((r) => r.textContent?.startsWith('Number of times'))!);
    await waitFor(() => expect(m.app.tiles[0].display).toBe('count'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.tiles[0].display ?? null).toBeNull());
  });

  it('opens the tile form from the display sheet', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    await user.click(screen.getByRole('link', { name: 'More settings', hidden: true }));
    await waitFor(() => expect(m.router.route.name).toBe('edit'));
  });

  it('shows the choices not offered yet, and opens what they need', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    // A greyed-out choice opens the form on the setting it needs.
    await user.click(screen.getByRole('button', { name: /Needs a goal/, hidden: true }));
    await waitFor(() => expect(m.router.route.name).toBe('edit'));
    expect(location.hash).toContain('fold=goal');
    expect(await screen.findByRole('button', { name: /^Goal/, expanded: true })).toBeInTheDocument();
  });

  it('plans an event from a greyed-out countdown', async () => {
    const user = userEvent.setup();
    await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    await user.click(screen.getByRole('button', { name: /Plan one/, hidden: true }));
    expect(within(await screen.findByRole('dialog')).getByRole('heading')).toHaveTextContent('Plan');
  });

  it('starts and stops a period', async () => {
    const user = userEvent.setup();
    const m = await loadApp(
      '#/',
      (api) =>
        void api.saveTile(
          { ...base, name: 'Sleep', icon: '😴', polarity: 'good', display_mode: 'frequency', span: 1 },
          [],
        ),
    );
    await user.click(await screen.findByRole('button', { name: 'Start · Sleep' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect((await events())[0].ended_at).toBeNull();
    expect(await screen.findByText(/Running since/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop · Sleep' }));
    await waitFor(async () => expect((await events())[0].ended_at).not.toBeNull());
    // Undo the stop: running again.
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!);
    await waitFor(async () => expect((await events())[0].ended_at).toBeNull());
  });

  it('asks for the measures when a period with measures stops', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      const t = api.saveTile({ ...base, name: 'Work', polarity: 'neutral', display_mode: 'frequency', span: 1 }, [
        { name: 'Tasks', unit: null },
      ]);
      api.saveEvent({ tile_id: t.id, occurred_at: new Date(Date.now() - 2 * HOUR).toISOString(), ended_at: null });
    });
    await user.click(await screen.findByRole('button', { name: 'Stop · Work' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Tasks/ }), '3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await events())[0].ended_at).not.toBeNull());
    expect(Object.values((await events())[0].measures!)).toEqual([3]);
  });

  it('asks to complete a planned event once its time came', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      const t = api.saveTile({ ...base, name: 'Run', polarity: 'good', display_mode: 'frequency' }, [
        { name: 'Distance', unit: 'km' },
      ]);
      // Planned an hour ahead, three hours ago.
      api.saveEvent({ tile_id: t.id, occurred_at: new Date(Date.now() + HOUR).toISOString(), measures: {} });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * HOUR });
    });
    await user.click(await screen.findByRole('button', { name: 'To complete · Run' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Complete');
    await user.click(within(dialog).getByRole('button', { name: /Didn't happen/ }));
    await waitFor(async () => expect(await events()).toHaveLength(0));
    expect(await screen.findByText("Removed: it didn't happen")).toBeInTheDocument();
  });

  it('reorders the tiles with the arrows', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'A' }, []);
      api.saveTile({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    await user.click(screen.getByRole('button', { name: 'Organize tiles' }));
    expect(screen.getByRole('button', { name: 'Move A up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move A down' }));
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['B', 'A']));
    await user.click(screen.getByRole('button', { name: 'Move A up' }));
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['A', 'B']));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('button', { name: '+1 A' })).toBeInTheDocument();
  });

  it('reorders the tiles by dragging the handle', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'A' }, []);
      api.saveTile({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    await user.click(screen.getByRole('button', { name: 'Organize tiles' }));
    const handle = screen.getByRole('button', { name: 'Move A' });
    const rowB = screen.getByRole('button', { name: 'Move B' }).closest('li')!;
    handle.setPointerCapture = () => {};
    document.elementFromPoint = () => rowB;
    await fireEvent.pointerDown(handle, { pointerId: 1 });
    await fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: 100 });
    await fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['B', 'A']));
  });

  it('moves a tile with a long press', async () => {
    const m = await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'A' }, []);
      api.saveTile({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    const cells = [...document.querySelectorAll<HTMLElement>('.cell[data-cell]')];
    const grid = cells[0].parentElement!;
    grid.setPointerCapture = () => {};
    // Lay the two tiles side by side: jsdom has no layout.
    cells.forEach((el, i) => {
      Object.defineProperty(el, 'offsetLeft', { configurable: true, value: i * 100 });
      Object.defineProperty(el, 'offsetTop', { configurable: true, value: 0 });
      Object.defineProperty(el, 'offsetWidth', { configurable: true, value: 100 });
      Object.defineProperty(el, 'offsetHeight', { configurable: true, value: 100 });
      el.getBoundingClientRect = () => ({
        left: i * 100,
        top: 0,
        width: 100,
        height: 100,
        right: i * 100 + 100,
        bottom: 100,
        x: i * 100,
        y: 0,
        toJSON() {},
      });
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const tileA = within(cells[0]).getByRole('button', { name: 'A' });
    await fireEvent.pointerDown(tileA, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    await vi.advanceTimersByTimeAsync(450);
    expect(document.querySelector('.ghost')).not.toBeNull();
    await fireEvent.pointerMove(grid, { pointerId: 1, clientX: 150, clientY: 50 });
    await fireEvent.pointerUp(grid, { pointerId: 1 });
    await vi.advanceTimersByTimeAsync(500);
    vi.useRealTimers();
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['B', 'A']));
  });

  it('does not lift a tile when the finger scrolls', async () => {
    await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'A' }, []);
      api.saveTile({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tileA = screen.getByRole('button', { name: 'A' });
    await fireEvent.pointerDown(tileA, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    await fireEvent.pointerMove(tileA, { pointerId: 1, clientX: 50, clientY: 90 });
    await vi.advanceTimersByTimeAsync(450);
    expect(document.querySelector('.ghost')).toBeNull();
  });

  it('opens a tile and the settings', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await user.click(await screen.findByRole('button', { name: 'Cigarette' }));
    await waitFor(() => expect(m.router.route.name).toBe('tile'));
    location.hash = '#/';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(m.router.route.name).toBe('settings'));
  });

  it('warns when the data cannot be kept on the device', async () => {
    await loadApp('#/', {
      storage: { persistent: false, problem: { issue: 'locked', detail: 'NoModificationAllowedError' } },
    });
    expect(await screen.findByText(/already open elsewhere/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('pauses when another tab takes the database', async () => {
    const m = await loadApp('#/', (api) => void api.saveTile({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    m.db.onDisplaced();
    expect(await screen.findByText('LifeLog is open in another tab')).toBeInTheDocument();
  });

  it('shows a habit to keep up, left aside for 3 days, as to resume, not as a success', async () => {
    const m = await loadApp('#/', (api) => {
      const t = api.saveTile(
        {
          ...base,
          name: 'Meditate',
          icon: '🧘',
          polarity: 'good',
          display_mode: 'abstinence',
          display: 'since',
          goal_kind: 'min',
          goal_count: 1,
          goal_period: 'day',
        },
        [],
      );
      api.saveEvent({ tile_id: t.id, occurred_at: new Date(Date.now() - 3 * 24 * HOUR).toISOString() });
    });
    const tile = (await screen.findByRole('button', { name: 'Meditate' })).closest('article')!;
    const line = await within(tile).findByText(/^Time to resume · last time on /);
    expect(line).toHaveClass('lapsed');
    expect(within(tile).getByText(/3 days/)).toHaveClass('lapsed');
    expect(m.viewOf(m.app.tiles[0], Date.now()).achievements.some((a) => a.kind === 'abstinence')).toBe(false);
    expect(screen.queryByText(/Achievement unlocked!.*without/)).not.toBeInTheDocument();
  });

  it('says when a good habit without goal was last done, with no alert', async () => {
    await loadApp('#/', (api) => {
      const t = api.saveTile(
        { ...base, name: 'Read', icon: '📚', polarity: 'good', display_mode: 'abstinence', display: 'since' },
        [],
      );
      api.saveEvent({ tile_id: t.id, occurred_at: new Date(Date.now() - 3 * 24 * HOUR).toISOString() });
    });
    const tile = (await screen.findByRole('button', { name: 'Read' })).closest('article')!;
    const line = await within(tile).findByText(/^last time on /);
    expect(line).not.toHaveClass('lapsed');
  });

  it('announces an achievement', async () => {
    const m = await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'Run', icon: '🏃', polarity: 'good', display_mode: 'frequency' }, []);
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    expect(await screen.findByText(/Achievement unlocked!.*Run/)).toBeInTheDocument();
    expect(await events()).toHaveLength(1);
  });
});
