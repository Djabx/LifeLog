import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '@app/test/app.svelte';
import { rawApi } from '@app/test/db';
import { blankTile } from '@app/lib/connectors/streams';
import { db } from '@app/lib/db/client';

const game = (id: string, winner: 'white' | 'black') =>
  JSON.stringify({
    id,
    speed: 'blitz',
    variant: 'standard',
    createdAt: Date.parse('2026-12-01T10:00:00Z'),
    lastMoveAt: Date.parse('2026-12-01T10:05:00Z'),
    status: 'mate',
    winner,
    players: { white: { user: { name: 'Alex', id: 'alex' } }, black: { user: { name: 'B', id: 'b' } } },
  });

async function open() {
  const user = userEvent.setup();
  const m = await loadApp('#/settings');
  await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
  await user.click(await screen.findByRole('button', { name: '＋ Add an account' }));
  // Without a server only Lichess is offered, since only it can be read by the device.
  expect(screen.queryByRole('button', { name: /^📆 Calendar/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: /^♟️ Lichess/ }));
  return { user, m };
}

describe('Lichess in Settings', () => {
  beforeEach(() => localStorage.clear());

  it('reads the games of a user into a new tile, and the token stays on the device', async () => {
    const f = vi.fn(async () => new Response(`${game('g1', 'white')}\n${game('g2', 'black')}\n`));
    vi.stubGlobal('fetch', f);
    const { user, m } = await open();
    await user.type(screen.getByLabelText('Lichess username'), 'Alex');
    await user.type(screen.getByLabelText(/Personal token/), 'tok');
    await user.click(screen.getAllByRole('button', { name: 'Read what is new' })[0]);
    expect(await screen.findByText(/2 read: 2 added/)).toBeInTheDocument();
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['Lichess games']));
    expect((await rawApi()).listEvents(m.app.tiles[0].id)).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem('lifelog.lichess')!)).toMatchObject({ username: 'Alex', token: 'tok' });
    await screen.findByRole('button', { name: 'Open the tile' });
    // Merged into another tile: the button opens that one.
    const own = m.app.tiles[0].id;
    const kept = (await db.write('saveTile', blankTile('All games', '🎲'), [])).id;
    await db.write('mergeTiles', kept, [{ id: own, fields: {} }]);
    await waitFor(() => expect(m.app.tiles.map((t) => t.id)).toEqual([kept]));
    await waitFor(async () => {
      await user.click(screen.getByRole('button', { name: 'Open the tile' }));
      expect(location.hash).toBe(`#/t/${kept}`);
    });
    vi.unstubAllGlobals();
  });

  it('needs a token for puzzles, and says what Lichess refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 401 })),
    );
    const { user } = await open();
    await user.type(screen.getByLabelText('Lichess username'), 'Alex');
    expect(screen.getAllByRole('button', { name: 'Read what is new' })[1]).toBeDisabled();
    expect(screen.getByText('Add a token to read puzzles.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Personal token/), 'bad');
    await user.click(screen.getAllByRole('button', { name: 'Read what is new' })[1]);
    expect(await screen.findByText(/refuses the token/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Forget this account' }));
    expect(localStorage.getItem('lifelog.lichess')).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('accounts panel without a server', () => {
  beforeEach(() => localStorage.clear());

  it('says what a device can read alone, keeps the Lichess account in view, and hides the add button once it is set', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('')),
    );
    const { user } = await open();
    expect(screen.getByText(/Calendars and forges need a LifeLog server/)).toBeInTheDocument();
    expect(screen.getByText(/the account and its token stay on this device/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Lichess username'), 'Alex');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('button', { name: '＋ Add an account' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Forget this account' }));
    expect(await screen.findByRole('button', { name: '＋ Add an account' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('opens one group at a time, the accounts first', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    const expanded = () =>
      screen
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-expanded') === 'true')
        .map((b) => b.textContent ?? '');
    expect(expanded().some((t) => /External accounts/.test(t))).toBe(true);
    await user.click(screen.getByRole('button', { name: /^Session/ }));
    expect(expanded().some((t) => /External accounts/.test(t))).toBe(false);
    expect(expanded().some((t) => /Session/.test(t))).toBe(true);
  });
});
