/** The Lichess account when a server reads it: set in Account and sync > External accounts. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer, json } from '../../test/server';

let server: FakeServer;
let account: Record<string, unknown> | null;
let sent: { method: string; path: string; body: Record<string, unknown> }[];

beforeEach(() => {
  server = new FakeServer();
  server.install();
  vi.stubGlobal('confirm', () => true);
  account = null;
  sent = [];
  server.handlers.push(({ url, method, body }) => {
    if (!url.pathname.startsWith('/api/v1/lichess')) return;
    if (method !== 'GET') sent.push({ method, path: url.pathname, body: (body ?? {}) as Record<string, unknown> });
    if (method === 'GET') return json({ account });
    if (method === 'PUT') {
      const b = body as Record<string, unknown>;
      account = {
        username: b.username,
        has_token: !!b.token,
        games_tracker: b.games_tracker,
        puzzles_tracker: b.puzzles_tracker,
        last_sync_at: null,
        last_error: null,
        stats: null,
        syncing: true,
      };
      return json({ account });
    }
    if (url.pathname.endsWith('/sync')) {
      account = { ...account, syncing: true };
      return json({ account }, 202);
    }
    if (method === 'DELETE') {
      account = null;
      return json(null, 204);
    }
  });
});

async function open() {
  const user = userEvent.setup();
  const m = await loadApp('#/settings');
  await waitFor(() => expect(m.sync.user).not.toBeNull());
  await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
  return { user, m };
}

describe('Lichess with a server', () => {
  it('is not offered as a section of its own, and makes the trackers the server fills', async () => {
    const { user, m } = await open();
    expect(screen.queryByRole('button', { name: /^Lichess/ })).toBeNull();
    await user.click(await screen.findByRole('button', { name: '＋ Add an account' }));
    expect(screen.getByRole('button', { name: /^📆 Calendar/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^♟️ Lichess/ }));
    await user.type(screen.getByLabelText('Lichess username'), 'Alex');
    await user.type(screen.getByLabelText(/Personal token/), 'lip_x');
    await user.click(screen.getByRole('checkbox', { name: /Read my puzzles/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Alex · read every 30 min/)).toBeInTheDocument();
    await waitFor(() => expect(m.app.trackers.map((t) => t.name).sort()).toEqual(['Lichess games', 'Lichess puzzles']));
    const put = sent.find((s) => s.method === 'PUT')!;
    expect(put.body).toMatchObject({ username: 'Alex', token: 'lip_x', lang: 'en' });
    expect(put.body.games_tracker).toEqual(expect.any(String));
    expect(put.body.puzzles_tracker).toEqual(expect.any(String));
  });

  it('needs a token for puzzles, reads on demand, and forgets the account', async () => {
    account = {
      username: 'Alex',
      has_token: false,
      games_tracker: null,
      puzzles_tracker: null,
      last_sync_at: '2026-12-08T10:00:00Z',
      last_error: JSON.stringify({ code: 'lichess.unknown_user', args: {}, text: 'Lichess ne connaît pas ce nom' }),
      stats: { games: 3, puzzles: 0, added: 2 },
      syncing: false,
    };
    const { user } = await open();
    expect(await screen.findByText(/Alex · read every 30 min/)).toBeInTheDocument();
    expect(screen.getByText(/3 game\(s\), 0 puzzle\(s\) read, 2 added/)).toBeInTheDocument();
    const row = () => screen.getByText(/Alex · read every 30 min/).closest('li') as HTMLElement;
    await user.click(within(row()).getByRole('button', { name: 'Source settings' }));
    // The server's failure is written in the language of the screen.
    expect(screen.getByText(/Lichess does not know this username/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Read now' }));
    await waitFor(() => expect(sent.some((s) => s.path === '/api/v1/lichess/sync')).toBe(true));
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.click(screen.getByRole('checkbox', { name: /Read my puzzles/ }));
    expect(screen.getByText('Add a token to read puzzles.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(within(row()).getByRole('button', { name: 'Source settings' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(account).toBeNull());
  });
});
