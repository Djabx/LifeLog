import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { rawApi } from '../../test/db';

const game = (id: string, winner: 'white' | 'black') =>
  JSON.stringify({ id, speed: 'blitz', variant: 'standard', createdAt: Date.parse('2026-12-01T10:00:00Z'), lastMoveAt: Date.parse('2026-12-01T10:05:00Z'), status: 'mate', winner, players: { white: { user: { name: 'Alex', id: 'alex' } }, black: { user: { name: 'B', id: 'b' } } } });

async function open() {
  const user = userEvent.setup();
  const m = await loadApp('#/settings');
  await user.click(await screen.findByRole('button', { name: /^Lichess/ }));
  return { user, m };
}

describe('Lichess in Settings', () => {
  beforeEach(() => localStorage.clear());

  it('reads the games of a user into a new tracker, and the token stays on the device', async () => {
    const f = vi.fn(async () => new Response(`${game('g1', 'white')}\n${game('g2', 'black')}\n`));
    vi.stubGlobal('fetch', f);
    const { user, m } = await open();
    await user.type(screen.getByLabelText('Lichess username'), 'Alex');
    await user.type(screen.getByLabelText(/Personal token/), 'tok');
    await user.click(screen.getAllByRole('button', { name: 'Read what is new' })[0]);
    expect(await screen.findByText(/2 read: 2 added/)).toBeInTheDocument();
    await waitFor(() => expect(m.app.trackers.map((t) => t.name)).toEqual(['Lichess games']));
    expect((await rawApi()).listEvents(m.app.trackers[0].id)).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem('lifelog.lichess')!)).toMatchObject({ username: 'Alex', token: 'tok' });
    await user.click(screen.getByRole('button', { name: 'Open the tracker' }));
    vi.unstubAllGlobals();
  });

  it('needs a token for puzzles, and says what Lichess refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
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
