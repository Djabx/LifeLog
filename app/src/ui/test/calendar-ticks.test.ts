import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import CalendarTicks from '../components/CalendarTicks.svelte';
import { sync } from '../../lib/sync/sync.svelte';
import { app } from '../../lib/state.svelte';
import { FakeServer, json } from '../../test/server';
import { rawApi, resetDb } from '../../test/db';

let server: FakeServer;
let sent: { method: string; path: string; body: Record<string, unknown> }[];
let listing = true;

const remote = [
  { url: 'https://cal.example.org/work', name: 'Work', color: null },
  { url: 'https://cal.example.org/home', name: 'Home', color: null },
];

beforeEach(async () => {
  await resetDb();
  server = new FakeServer();
  server.install();
  sent = [];
  listing = true;
  sync.mode = 'server';
  sync.user = { id: 'u1', display_name: 'Alex' };
  server.handlers.push(({ url, method, body }) => {
    const p = url.pathname;
    if (p === '/api/v1/caldav-accounts/d1/calendars') return listing ? json({ calendars: remote }) : json({}, 502);
    if (!p.startsWith('/api/v1/calendars')) return undefined;
    sent.push({ method, path: p, body: (body ?? {}) as Record<string, unknown> });
    return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ calendar: {} }, 201);
  });
});

afterEach(() => {
  app.trackers = [];
  sync.mode = 'solo';
  sync.user = null;
});

describe('CalendarTicks', () => {
  it('ticking a calendar makes a counter named after it and links it', async () => {
    const api = await rawApi();
    const user = userEvent.setup();
    const changed = vi.fn();
    render(CalendarTicks, { props: { account: 'd1', feeds: [], onchanged: changed } });
    await user.click(await screen.findByRole('checkbox', { name: /Work/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const [made] = api.listTrackers().filter((x) => x.name === 'Work');
    expect(made.icon).toBe('📆');
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/api/v1/calendars',
      body: {
        tracker_id: made.id,
        name: 'Work',
        source: { kind: 'account', account: 'd1', calendar: 'https://cal.example.org/work' },
      },
    });
    expect(changed).toHaveBeenCalled();
  });

  it('shows the calendars already linked as ticked, and unticking unlinks after a confirmation', async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    const feeds = [{ id: 'f1', tracker_id: 't1', account_id: 'd1', name: 'Home' }];
    render(CalendarTicks, { props: { account: 'd1', feeds, onchanged: changed } });
    const home = await screen.findByRole('checkbox', { name: /Home/ });
    expect(home).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Work/ })).not.toBeChecked();
    vi.stubGlobal('confirm', () => false);
    await user.click(home);
    expect(sent).toHaveLength(0);
    vi.stubGlobal('confirm', () => true);
    await user.click(home);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: 'DELETE', path: '/api/v1/calendars/f1' });
    expect(changed).toHaveBeenCalled();
  });

  it('says so when the calendars of the account cannot be listed', async () => {
    listing = false;
    render(CalendarTicks, { props: { account: 'd1', feeds: [], onchanged: vi.fn() } });
    expect(await screen.findByText(/cannot be listed/)).toBeInTheDocument();
  });
});
