import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import type { TrackerInput } from '../../lib/types';

const base: TrackerInput = { name: '', icon: '🚬', color: null, polarity: 'bad', display_mode: 'abstinence', goal_kind: null, goal_count: null, goal_period: null };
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
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette' }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', grp: 'Health' }, []);
      void api.saveTracker({ ...base, name: 'Weight', polarity: 'neutral', grp: 'Health' }, []);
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
    expect(localStorage.getItem('lifelog.homeGroup')).toBeNull();
  });

  it('shows pinned trackers as tiles and the rest as a list, with a +1 on rows you type into', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTracker({ ...base, name: 'Coffee', polarity: 'neutral' }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
    });
    const list = await screen.findByRole('region', { name: 'List' });
    expect(within(list).getByText('Coffee')).toBeInTheDocument();
    expect(within(list).getByText('Steps')).toBeInTheDocument();
    expect(within(list).queryByText('Cigarette')).not.toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: /^Log|^\+1/ })).toHaveLength(1);
    await user.click(within(list).getByRole('button', { name: /\+1 Coffee/ }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    await user.click(within(list).getByRole('button', { name: 'Steps' }));
    await waitFor(() => expect(m.router.route.name).toBe('tracker'));
  });

  it('selects several rows and sends them to the trash, with undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
      void api.saveTracker({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
    });
    const list = await screen.findByRole('region', { name: 'List' });
    await user.click(within(list).getByRole('button', { name: 'Select' }));
    expect(within(list).queryByRole('button', { name: /^\+1/ })).not.toBeInTheDocument();
    const bar = screen.getByRole('toolbar', { name: 'Select' });
    expect(within(bar).getByRole('button', { name: /Trash/ })).toBeDisabled();
    await user.click(within(list).getByRole('button', { name: 'All' }));
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Steps' }));
    expect(within(bar).getByText('1 selected')).toBeInTheDocument();
    // Declining the confirmation keeps everything.
    vi.stubGlobal('confirm', () => false);
    await user.click(within(bar).getByRole('button', { name: /Trash/ }));
    expect(m.app.trackers).toHaveLength(3);
    vi.stubGlobal('confirm', () => true);
    await user.click(within(bar).getByRole('button', { name: /Trash/ }));
    await waitFor(() => expect(m.app.trackers.map((tr) => tr.name)).toEqual(['Cigarette', 'Steps']));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.trackers).toHaveLength(3));
    // Cancelling leaves the selection mode.
    await user.click(within(await screen.findByRole('region', { name: 'List' })).getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
  });

  it('puts the selected rows in an existing or a new group, with undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette', pinned: 1, grp: 'Habits' }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
      void api.saveTracker({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
    });
    const grpOf = (n: string) => m.app.trackers.find((tr) => tr.name === n)?.grp ?? null;
    const select = async (...names: string[]) => {
      const list = await screen.findByRole('region', { name: 'List' });
      await user.click(within(list).getByRole('button', { name: 'Select' }));
      for (const n of names) await user.click(within(list).getByRole('button', { name: n }));
    };
    await select('Steps');
    await user.click(screen.getByRole('button', { name: /Group$/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Habits' }));
    await waitFor(() => expect(grpOf('Steps')).toBe('Habits'));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(grpOf('Steps')).toBeNull());
    // A new group for two rows at once.
    await select('Steps', 'Weight');
    await user.click(screen.getByRole('button', { name: /Group$/ }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('button', { name: 'Assign' })).toBeDisabled();
    await user.type(within(dlg).getByRole('textbox'), 'Health');
    await user.click(within(dlg).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect([grpOf('Steps'), grpOf('Weight')]).toEqual(['Health', 'Health']));
    // And out of any group again.
    await user.click(await screen.findByRole('button', { name: /^Health/ }));
    await user.click(within(await screen.findByRole('region', { name: 'List' })).getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'All' }));
    await user.click(screen.getByRole('button', { name: /Group$/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove from group' }));
    await waitFor(() => expect([grpOf('Steps'), grpOf('Weight')]).toEqual([null, null]));
  });

  it('searches every group live, shows the matches as rows, and closes', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette' }, []);
      void api.saveTracker({ ...base, name: 'Fréquence cardiaque', polarity: 'neutral', manual: 0, grp: 'Health' }, []);
      void api.saveTracker({ ...base, name: 'Poids', polarity: 'neutral', grp: 'Health' }, []);
    });
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const box = screen.getByRole('searchbox', { name: 'Search' });
    await user.type(box, 'frequ');
    const list = await screen.findByRole('region', { name: 'List' });
    expect(within(list).getByText('Fréquence cardiaque')).toBeInTheDocument();
    expect(within(list).queryByText('Poids')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await user.clear(box);
    await user.type(box, 'health');
    expect(within(await screen.findByRole('region', { name: 'List' })).getAllByRole('button', { name: /^(Poids|Fréquence cardiaque)$/ })).toHaveLength(2);
    await user.clear(box);
    await user.type(box, 'zzz');
    expect(await screen.findByText('No tracker matches.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByText('Cigarette')).toBeInTheDocument();
  });

  it('finds trackers by where their entries come from, even without a group', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette' }, []);
      const t = api.saveTracker({ ...base, name: 'Pouls', polarity: 'neutral', manual: 0 }, []);
      api.importHealth(t.id, [{ id: 'e1', key: 'hr', uid: 'e1', start: '2026-12-02T07:00:00.000Z', end: null, tz_offset: 60, measures: null, note: null, hash: 'h' }]);
    });
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'apple');
    const list = await screen.findByRole('region', { name: 'List' });
    expect(within(list).getByText('Pouls')).toBeInTheDocument();
    expect(within(list).queryByText('Cigarette')).not.toBeInTheDocument();
  });

  it('pins, unpins and archives the selected rows, with undo', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette', pinned: 1 }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
      void api.saveTracker({ ...base, name: 'Weight', polarity: 'neutral', manual: 0 }, []);
    });
    const tr = (n: string) => m.app.trackers.find((x) => x.name === n);
    const select = async (...names: string[]) => {
      const list = await screen.findByRole('region', { name: 'List' });
      await user.click(within(list).getByRole('button', { name: 'Select' }));
      for (const n of names) await user.click(within(list).getByRole('button', { name: n }));
    };
    await select('Steps', 'Weight');
    await user.click(screen.getByRole('button', { name: /Pin$/ }));
    await waitFor(() => expect([tr('Steps')?.pinned, tr('Weight')?.pinned]).toEqual([1, 1]));
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!);
    await waitFor(() => expect(tr('Steps')?.pinned ?? null).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    await user.type(screen.getByRole('searchbox'), 'e');
    await select('Steps');
    await user.click(screen.getByRole('button', { name: /Archive$/ }));
    await waitFor(() => expect(tr('Steps')).toBeUndefined());
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(0)!);
    await waitFor(() => expect(tr('Steps')).toBeDefined());
  });

  it('lists an external-only group by default, and switches to tiles', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    localStorage.removeItem('lifelog.homeModes');
    Object.assign(Element.prototype, { getAnimations: () => [], animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }) });
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette' }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0, grp: 'Health' }, []);
    });
    await user.click(await screen.findByRole('button', { name: /^Health/ }));
    expect(screen.getByRole('region', { name: 'List' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Tiles/ }));
    expect(screen.queryByRole('region', { name: 'List' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('lifelog.homeModes')!)).toEqual({ Health: 'tiles' });
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.queryByRole('group', { name: 'Group display' })).not.toBeInTheDocument();
  });

  it('shows no chips without groups, and no menu on tiles fed by external data', async () => {
    localStorage.removeItem('lifelog.homeGroup');
    await loadApp('#/', (api) => {
      void api.saveTracker({ ...base, name: 'Cigarette' }, []);
      void api.saveTracker({ ...base, name: 'Steps', polarity: 'neutral', manual: 0 }, []);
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
    await waitFor(() => expect(m.app.trackers).toHaveLength(7));
    expect(m.app.events.length).toBeGreaterThan(500);
    // Measures land on their fields.
    const run = m.app.trackers.find((t) => t.icon === '🏃')!;
    const fields = m.app.fields.filter((f) => f.tracker_id === run.id).map((f) => f.id);
    const ev = m.app.events.find((e) => e.tracker_id === run.id)!;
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

  it('logs an event with +1 and undoes it', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await user.click(await screen.findByRole('button', { name: '+1 Cigarette' }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    expect(await screen.findByText('Cigarette: logged')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.events).toHaveLength(0));
  });

  it('asks for the measures of a tracker that has some', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Run', icon: '🏃', polarity: 'good', display_mode: 'frequency' }, [{ name: 'Distance', unit: 'km' }]));
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: /Distance/ });
    await user.type(input, '5,5');
    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'easy');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    expect(Object.values(m.app.events[0].measures!)).toEqual([5.5]);
    expect(m.app.events[0].note).toBe('easy');
  });

  it('refuses a measure that is not a number', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Run' }, [{ name: 'Distance', unit: 'km' }]));
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Distance/ }), 'far');
    await fireEvent.submit(dialog.querySelector('form')!);
    expect(await screen.findByText('Enter a number, for example 12 or 12.5')).toBeInTheDocument();
    expect(m.app.events).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('logs an earlier event from the menu', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Earlier/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Yesterday' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    const ago = Date.now() - Date.parse(m.app.events[0].occurred_at);
    expect(ago).toBeGreaterThan(23 * HOUR);
  });

  it('logs now from the menu', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Now/ }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
  });

  it('plans an event, then shows the countdown', async () => {
    const user = userEvent.setup();
    // Late evening: the default plan must still be tomorrow, not the day after.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 4, 23, 3).getTime() });
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Concert', icon: '🎸', polarity: 'good', display_mode: 'frequency' }, []));
    await screen.findByRole('button', { name: '+1 Concert' });
    await user.click(menu('Concert'));
    await user.click(screen.getByRole('menuitem', { name: /Plan/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Plan');
    await user.click(within(dialog).getByRole('button', { name: 'Plan' }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    expect(Date.parse(m.app.events[0].occurred_at)).toBeGreaterThan(Date.now());
    expect(await screen.findByText(/Concert: planned/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Concert' })).toHaveTextContent('tomorrow');
  });

  it('changes what the tile shows, and undoes it', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    const radios = screen.getAllByRole('radio', { hidden: true });
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    await user.click(radios.find((r) => r.textContent?.startsWith('Number of times'))!);
    await waitFor(() => expect(m.app.trackers[0].display).toBe('count'));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.trackers[0].display ?? null).toBeNull());
  });

  it('opens the tracker form from the display sheet', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    await user.click(screen.getByRole('link', { name: 'More settings', hidden: true }));
    await waitFor(() => expect(m.router.route.name).toBe('edit'));
  });

  it('shows the choices not offered yet, and opens what they need', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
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
    await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    await user.click(menu('Cigarette'));
    await user.click(screen.getByRole('menuitem', { name: /Show on the tile/ }));
    await user.click(screen.getByRole('button', { name: /Plan one/, hidden: true }));
    expect(within(await screen.findByRole('dialog')).getByRole('heading')).toHaveTextContent('Plan');
  });

  it('starts and stops a period', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Sleep', icon: '😴', polarity: 'good', display_mode: 'frequency', span: 1 }, []));
    await user.click(await screen.findByRole('button', { name: 'Start · Sleep' }));
    await waitFor(() => expect(m.app.events).toHaveLength(1));
    expect(m.app.events[0].ended_at).toBeNull();
    expect(await screen.findByText(/Running since/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop · Sleep' }));
    await waitFor(() => expect(m.app.events[0].ended_at).not.toBeNull());
    // Undo the stop: running again.
    await user.click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!);
    await waitFor(() => expect(m.app.events[0].ended_at).toBeNull());
  });

  it('asks for the measures when a period with measures stops', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      const t = api.saveTracker({ ...base, name: 'Work', polarity: 'neutral', display_mode: 'frequency', span: 1 }, [{ name: 'Tasks', unit: null }]);
      api.saveEvent({ tracker_id: t.id, occurred_at: new Date(Date.now() - 2 * HOUR).toISOString(), ended_at: null });
    });
    await user.click(await screen.findByRole('button', { name: 'Stop · Work' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Tasks/ }), '3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.events[0].ended_at).not.toBeNull());
    expect(Object.values(m.app.events[0].measures!)).toEqual([3]);
  });

  it('asks to complete a planned event once its time came', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      const t = api.saveTracker({ ...base, name: 'Run', polarity: 'good', display_mode: 'frequency' }, [{ name: 'Distance', unit: 'km' }]);
      // Planned an hour ahead, three hours ago.
      api.saveEvent({ tracker_id: t.id, occurred_at: new Date(Date.now() + HOUR).toISOString(), measures: {} });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * HOUR });
    });
    await user.click(await screen.findByRole('button', { name: 'To complete · Run' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Complete');
    await user.click(within(dialog).getByRole('button', { name: /Didn't happen/ }));
    await waitFor(() => expect(m.app.events).toHaveLength(0));
    expect(await screen.findByText("Removed: it didn't happen")).toBeInTheDocument();
  });

  it('reorders the trackers with the arrows', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      api.saveTracker({ ...base, name: 'A' }, []);
      api.saveTracker({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    await user.click(screen.getByRole('button', { name: 'Reorder trackers' }));
    expect(screen.getByRole('button', { name: 'Move A up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move A down' }));
    await waitFor(() => expect(m.app.trackers.map((t) => t.name)).toEqual(['B', 'A']));
    await user.click(screen.getByRole('button', { name: 'Move A up' }));
    await waitFor(() => expect(m.app.trackers.map((t) => t.name)).toEqual(['A', 'B']));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('button', { name: '+1 A' })).toBeInTheDocument();
  });

  it('reorders the trackers by dragging the handle', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => {
      api.saveTracker({ ...base, name: 'A' }, []);
      api.saveTracker({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    await user.click(screen.getByRole('button', { name: 'Reorder trackers' }));
    const handle = screen.getByRole('button', { name: 'Move A' });
    const rowB = screen.getByRole('button', { name: 'Move B' }).closest('li')!;
    handle.setPointerCapture = () => {};
    document.elementFromPoint = () => rowB;
    await fireEvent.pointerDown(handle, { pointerId: 1 });
    await fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: 100 });
    await fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() => expect(m.app.trackers.map((t) => t.name)).toEqual(['B', 'A']));
  });

  it('moves a tile with a long press', async () => {
    const m = await loadApp('#/', (api) => {
      api.saveTracker({ ...base, name: 'A' }, []);
      api.saveTracker({ ...base, name: 'B' }, []);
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
      el.getBoundingClientRect = () => ({ left: i * 100, top: 0, width: 100, height: 100, right: i * 100 + 100, bottom: 100, x: i * 100, y: 0, toJSON() {} });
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
    await waitFor(() => expect(m.app.trackers.map((t) => t.name)).toEqual(['B', 'A']));
  });

  it('does not lift a tile when the finger scrolls', async () => {
    await loadApp('#/', (api) => {
      api.saveTracker({ ...base, name: 'A' }, []);
      api.saveTracker({ ...base, name: 'B' }, []);
    });
    await screen.findByRole('button', { name: '+1 A' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const tileA = screen.getByRole('button', { name: 'A' });
    await fireEvent.pointerDown(tileA, { pointerId: 1, button: 0, clientX: 50, clientY: 50 });
    await fireEvent.pointerMove(tileA, { pointerId: 1, clientX: 50, clientY: 90 });
    await vi.advanceTimersByTimeAsync(450);
    expect(document.querySelector('.ghost')).toBeNull();
  });

  it('opens a tracker and the settings', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await user.click(await screen.findByRole('button', { name: 'Cigarette' }));
    await waitFor(() => expect(m.router.route.name).toBe('tracker'));
    location.hash = '#/';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(m.router.route.name).toBe('settings'));
  });

  it('warns when the data cannot be kept on the device', async () => {
    await loadApp('#/', { storage: { persistent: false, problem: { issue: 'locked', detail: 'NoModificationAllowedError' } } });
    expect(await screen.findByText(/already open elsewhere/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('pauses when another tab takes the database', async () => {
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base, name: 'Cigarette' }, []));
    await screen.findByRole('button', { name: '+1 Cigarette' });
    m.db.onDisplaced();
    expect(await screen.findByText('LifeLog is open in another tab')).toBeInTheDocument();
  });

  it('shows a habit to keep up, left aside for 3 days, as to resume, not as a success', async () => {
    const m = await loadApp('#/', (api) => {
      const t = api.saveTracker({ ...base, name: 'Meditate', icon: '🧘', polarity: 'good', display_mode: 'abstinence', display: 'since', goal_kind: 'min', goal_count: 1, goal_period: 'day' }, []);
      api.saveEvent({ tracker_id: t.id, occurred_at: new Date(Date.now() - 3 * 24 * HOUR).toISOString() });
    });
    const tile = (await screen.findByRole('button', { name: 'Meditate' })).closest('article')!;
    const line = await within(tile).findByText(/^Time to resume · last time on /);
    expect(line).toHaveClass('lapsed');
    expect(within(tile).getByText(/3 days/)).toHaveClass('lapsed');
    expect(m.viewOf(m.app.trackers[0], Date.now()).achievements.some((a) => a.kind === 'abstinence')).toBe(false);
    expect(screen.queryByText(/Achievement unlocked!.*without/)).not.toBeInTheDocument();
  });

  it('says when a good habit without goal was last done, with no alert', async () => {
    await loadApp('#/', (api) => {
      const t = api.saveTracker({ ...base, name: 'Read', icon: '📚', polarity: 'good', display_mode: 'abstinence', display: 'since' }, []);
      api.saveEvent({ tracker_id: t.id, occurred_at: new Date(Date.now() - 3 * 24 * HOUR).toISOString() });
    });
    const tile = (await screen.findByRole('button', { name: 'Read' })).closest('article')!;
    const line = await within(tile).findByText(/^last time on /);
    expect(line).not.toHaveClass('lapsed');
  });

  it('announces an achievement', async () => {
    const m = await loadApp('#/', (api) => {
      api.saveTracker({ ...base, name: 'Run', icon: '🏃', polarity: 'good', display_mode: 'frequency' }, []);
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+1 Run' }));
    expect(await screen.findByText(/Achievement unlocked!.*Run/)).toBeInTheDocument();
    expect(m.app.events).toHaveLength(1);
  });
});
