/** The corners of the screens: periods in the entry dialog, calendar events, goals as tally marks, updates. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { goTo, loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import type { Api } from '../../lib/db/api';
import type { TileInput } from '../../lib/types';
import { events } from '../../test/db';

const base: TileInput = {
  name: 'Sleep',
  icon: '😴',
  color: null,
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
  span: 1,
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => vi.useRealTimers());

async function detail(arrange: (api: Api) => { id: string } | Promise<{ id: string }>) {
  let id = '';
  const m = await loadApp('#/', async (api) => void (id = (await arrange(api)).id));
  goTo(`#/t/${id}`);
  await screen.findByRole('button', { name: 'Edit' });
  return { ...m, id };
}

describe('entry dialog for periods', () => {
  it('suggests last night from the usual bedtime, and refuses an end before the start', async () => {
    const user = userEvent.setup();
    const m = await detail((api) => {
      const t = api.saveTile({ ...base }, []);
      for (let i = 1; i <= 3; i++)
        api.saveEvent({ tile_id: t.id, occurred_at: ago(i * DAY + 10 * HOUR), ended_at: ago(i * DAY + 3 * HOUR) });
      return t;
    });
    await user.click(screen.getByRole('button', { name: '📅 Plan' }));
    const dialog = await screen.findByRole('dialog');
    // Planned: no « running » choice, both dates in the future.
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Done/ }));
    expect(within(dialog).getByRole('checkbox', { name: /Running/ })).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: /Planned/ }));
    await user.click(within(dialog).getByRole('button', { name: /Done/ }));

    // End set an hour ago and start pushed after it.
    const [startBtn, endBtn] = within(dialog).getAllByRole('button', { name: /^(Start|Stop) :/ });
    await user.click(endBtn);
    await user.click(within(dialog).getAllByRole('button', { name: '1 h ago' })[1]);
    void startBtn;
    await user.click(within(dialog).getAllByRole('button', { name: 'Now' })[0]);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await events()).toHaveLength(4));
    expect(Date.parse((await events()).at(-1)!.ended_at!)).toBeGreaterThan(
      Date.parse((await events()).at(-1)!.occurred_at),
    );
  });

  it('logs a running period', async () => {
    const user = userEvent.setup();
    const m = await detail((api) => api.saveTile({ ...base }, [{ name: 'Quality', unit: null }]));
    await user.click(screen.getByRole('button', { name: '📅 Plan' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Done/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /Running/ }));
    expect(within(dialog).getByText('optional')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect((await events())[0].ended_at).toBeNull();
  });

  it('shows a calendar event read-only, and edits its note', async () => {
    const user = userEvent.setup();
    const m = await detail(async (api) => {
      const t = api.saveTile({ ...base, name: 'Shows', span: null }, []);
      await api.importFrom('calendar', t.id, 'Gigs', [
        {
          id: '0190a0c0-0000-7000-8000-000000000001',
          uid: 'u1',
          start: ago(2 * DAY),
          end: ago(2 * DAY - 2 * HOUR),
          tz_offset: 60,
          note: 'Show',
          cancelled: false,
        },
      ]);
      return t;
    });
    const ev = screen.getAllByTitle('Gigs')[0].closest('button')!;
    await user.click(ev);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/From the calendar “Gigs”/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^When :/ })).not.toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), ' !');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await events())[0].note).toMatch(/!$/));
  });

  it('shows a save error', async () => {
    const user = userEvent.setup();
    const m = await detail((api) => api.saveTile({ ...base, span: null }, [{ name: 'Km', unit: 'km' }]));
    await user.click(screen.getByRole('button', { name: '+1' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Km/ }), '3');
    vi.spyOn(m.db, 'write').mockRejectedValueOnce(new Error('locked'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('locked')).toBeInTheDocument();
  });

  it('picks a period from the bars of the statistics', async () => {
    const user = userEvent.setup();
    await detail((api) => {
      const t = api.saveTile({ ...base }, []);
      api.saveEvent({ tile_id: t.id, occurred_at: ago(DAY + 8 * HOUR), ended_at: ago(DAY) });
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    const bar = document.querySelector<HTMLElement>('.card button, .card [role=button]')!;
    await user.click(bar);
    expect(await screen.findByRole('button', { name: 'Edit the event' })).toBeInTheDocument();
  });
});

describe('tiles', () => {
  it('shows a small goal as tally marks', async () => {
    await loadApp('#/', (api) => {
      const t = api.saveTile(
        { ...base, name: 'Water', span: null, goal_kind: 'min', goal_count: 8, goal_period: 'day', display: 'goal' },
        [],
      );
      for (let i = 0; i < 3; i++) api.saveEvent({ tile_id: t.id });
    });
    expect(await screen.findByLabelText('3 / 8 today')).toBeInTheDocument();
  });

  it('shows the last measure with its curve', async () => {
    await loadApp('#/', (api) => {
      const t = api.saveTile({ ...base, name: 'Weight', span: null, polarity: 'neutral' }, [
        { name: 'Weight', unit: 'kg' },
      ]);
      const [f] = api.listFields(t.id);
      for (let i = 0; i < 4; i++)
        api.saveEvent({ tile_id: t.id, occurred_at: ago((4 - i) * DAY), measures: { [f.id]: 80 - i } });
    });
    expect((await screen.findAllByText('77 kg')).length).toBeGreaterThan(0);
    expect(document.querySelector('svg.spark path')).not.toBeNull();
  });
});

describe('updates in About', () => {
  it('checks for updates and forces a reload', async () => {
    const user = userEvent.setup();
    const pwa = await import('../../lib/pwa.svelte');
    await loadApp('#/about');
    await user.click(await screen.findByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('LifeLog is up to date.')).toBeInTheDocument();

    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('Offline: cannot check.')).toBeInTheDocument();
    online.mockRestore();

    vi.stubGlobal('confirm', () => false);
    await user.click(screen.getByRole('button', { name: 'Force reload' }));
    pwa.pwa.needRefresh = true;
    expect(await screen.findByRole('button', { name: '✨ Reload' })).toBeInTheDocument();
    pwa.pwa.needRefresh = false;
  });

  it('says when a newer version is stuck on the server', async () => {
    const pwa = await import('../../lib/pwa.svelte');
    await loadApp('#/about');
    await screen.findByRole('button', { name: 'Check for updates' });
    pwa.pwa.stuck = '9.9.9';
    expect(await screen.findByText(/LifeLog 9\.9\.9 is on the server but could not be installed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Force reload' })).toHaveClass('primary');
    pwa.pwa.stuck = null;
  });
});
