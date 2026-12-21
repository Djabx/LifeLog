/** The diagnostic panel of a connector account (🩺): the last readings and the lists its manifest declares. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import ConnectorAccounts from '../components/ConnectorAccounts.svelte';
import { sync } from '../../lib/sync/sync.svelte';
import { app } from '../../lib/state.svelte';
import { FakeServer, json } from '../../test/server';
import { resetDb } from '../../test/db';

let server: FakeServer;
let readings: object[];
let syncs: number;
let diagStatus: number;

const item = (label: string, status = '') => ({ label, sub: 'appid 1', status });
const reading = (over: object = {}) => ({
  id: 'r1',
  at: '2026-12-17T13:02:00.000Z',
  duration_ms: 41_000,
  ok: false,
  added: 4,
  error: JSON.stringify({ code: 'steam.private', args: {}, text: 'x' }),
  details: {
    in_error: { total: 3, items: [item('Hades II', '500'), item('Dota 2', '500')] },
    set_aside: { total: 1, items: [item('Portal 2')] },
  },
  ...over,
});

beforeEach(async () => {
  await resetDb();
  server = new FakeServer();
  server.install();
  sync.mode = 'server';
  sync.user = { id: 'u1', display_name: 'Alex' };
  readings = [reading()];
  syncs = 0;
  diagStatus = 200;
  server.handlers.push(({ url, method }) => {
    if (!url.pathname.startsWith('/api/v1/connectors/steam/')) return undefined;
    if (url.pathname.endsWith('/diagnostics')) return diagStatus === 200 ? json({ readings }) : json({}, diagStatus);
    if (url.pathname.endsWith('/sync')) {
      syncs++;
      return json({}, 202);
    }
    if (method === 'GET') {
      return json({
        accounts: [
          {
            id: 'a1',
            connector: 'steam',
            name: 'Gabe',
            last_sync_at: null,
            last_error: null,
            stored: ['key'],
            links: [],
          },
        ],
      });
    }
    return undefined;
  });
});
afterEach(() => {
  app.tiles = [];
  sync.mode = 'solo';
  sync.user = null;
  vi.restoreAllMocks();
});

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByText('Steam · Gabe');
  await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
};

describe('connector diagnostics', () => {
  it('lists what the connector reports, as its manifest declares', async () => {
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    expect(await screen.findByText('Games in error (3)')).toBeInTheDocument();
    expect(screen.getByText('Hades II')).toBeInTheDocument();
    expect(screen.getAllByText('· 500')).toHaveLength(2);
    expect(screen.getByText('Games set aside (private stats) (1)')).toBeInTheDocument();
    // 3 in total, 2 kept by the server.
    expect(screen.getByText('… and 1 more')).toBeInTheDocument();
    expect(screen.getByText(/Make your Steam profile/)).toBeInTheDocument();
    expect(screen.getByText(/under a minute/)).toBeInTheDocument();
  });

  it('shows the history, with a success and a failure', async () => {
    readings = [reading(), reading({ id: 'r2', ok: true, error: null, duration_ms: 125_000 })];
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    await user.click(await screen.findByRole('button', { name: 'History' }));
    expect(screen.getByText('The last 30 readings, kept for 30 days.')).toBeInTheDocument();
    expect(screen.getByText('✅ Succeeded')).toBeInTheDocument();
    expect(screen.getByText(/2 min/)).toBeInTheDocument();
    expect(screen.getAllByText(/Failed:/)).toHaveLength(1);
  });

  it('says so when nothing was read yet or the server cannot say', async () => {
    readings = [];
    const user = userEvent.setup();
    const { unmount } = render(ConnectorAccounts, {});
    await open(user);
    expect(await screen.findByText('Not read yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'History', pressed: false }));
    expect(screen.getByText('No reading noted.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'History', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Details', pressed: false })).toBeInTheDocument();
    unmount();
    diagStatus = 404;
    render(ConnectorAccounts, {});
    await open(user);
    expect(await screen.findByText(/Diagnostics unavailable/)).toBeInTheDocument();
    diagStatus = 200;
    await user.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('Not read yet.')).toBeInTheDocument();
  });

  it('says when the device is offline', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    diagStatus = 404;
    render(ConnectorAccounts, {});
    await open(user);
    expect(await screen.findByText(/You are offline/)).toBeInTheDocument();
  });

  it('reads again and copies a report that holds what the panel shows', async () => {
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    await screen.findByText('Hades II');
    await user.click(screen.getByRole('button', { name: /Read again now/ }));
    await waitFor(() => expect(syncs).toBe(1));
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(screen.getByRole('button', { name: /Copy the report/ }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    const text = write.mock.calls[0][0];
    expect(text).toContain('steam · Gabe');
    expect(text).toContain('Games in error (3)');
    expect(text).toContain('- Hades II · appid 1 · 500');
    expect(text).toContain('History');
  });
});
