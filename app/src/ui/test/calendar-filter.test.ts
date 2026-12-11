/** Changing which events an already linked calendar brings. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import CalendarLink from '../components/CalendarLink.svelte';
import { sync } from '../../lib/sync/sync.svelte';
import type { Tracker } from '../../lib/types';
import { FakeServer, json } from '../../test/server';

let server: FakeServer;
let sent: unknown[];

const feed = (over: object = {}) => ({
  id: 'f1',
  tracker_id: 't1',
  kind: 'caldav',
  name: 'Gigs',
  hint: 'iCloud',
  account_id: 'a1',
  icon: null,
  settings: { include_past: true },
  last_sync_at: null,
  last_error: null,
  stats: null,
  ...over,
});

beforeEach(() => {
  server = new FakeServer();
  server.install();
  sent = [];
  sync.mode = 'server';
  sync.user = { id: 'u1', display_name: 'Alex' };
});

afterEach(() => {
  sync.mode = 'solo';
  sync.user = null;
});

describe('CalendarLink: filter of a linked calendar', () => {
  it('starts from what is saved, sends the new filter and shows it saved', async () => {
    let current = feed({ settings: { include_past: false, title_filter: 'Concert' } });
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/calendars' && method === 'GET') return json({ calendars: [current] });
      if (url.pathname === '/api/v1/caldav-accounts') return json({ accounts: [] });
      if (url.pathname === '/api/v1/calendars/f1/settings' && method === 'PATCH') {
        sent.push(body);
        current = feed({ settings: body });
        return json({ calendar: current });
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(CalendarLink, { props: { tracker: { id: 't1' } as Tracker } });
    await user.click(await screen.findByRole('button', { name: /Settings/ }));
    const input = screen.getByLabelText('Only if the title contains…');
    expect(input).toHaveValue('Concert');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await user.clear(input);
    await user.type(input, '  Opéra ');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual([{ include_past: true, title_filter: 'Opéra' }]));
    // The editor closes once it is saved.
    await waitFor(() => expect(screen.queryByLabelText('Only if the title contains…')).toBeNull());
  });

  it('sends no filter when it is emptied, and can be cancelled', async () => {
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/calendars' && method === 'GET')
        return json({ calendars: [feed({ settings: { title_filter: 'x' } })] });
      if (url.pathname === '/api/v1/caldav-accounts') return json({ accounts: [] });
      if (url.pathname === '/api/v1/calendars/f1/settings') {
        sent.push(body);
        return json({ calendar: feed() });
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(CalendarLink, { props: { tracker: { id: 't1' } as Tracker } });
    const open = await screen.findByRole('button', { name: /Settings/ });
    await user.click(open);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Only if the title contains…')).toBeNull();
    await user.click(open);
    await user.clear(screen.getByLabelText('Only if the title contains…'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual([{ include_past: true, title_filter: '' }]));
  });
});
