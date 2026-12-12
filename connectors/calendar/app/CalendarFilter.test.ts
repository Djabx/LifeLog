/** Changing which events an already linked calendar brings. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import ConnectorLinks from '@app/ui/components/ConnectorLinks.svelte';
import { sync } from '@app/lib/sync/sync.svelte';
import type { Tile } from '@app/lib/types';
import { FakeServer, json } from '@app/test/server';

let server: FakeServer;
let sent: unknown[];

/** An account with its one link to the tile t1: the calendar it follows and what it brings. */
const feed = (settings: object = {}) => ({
  id: 'a1',
  name: 'me · iCloud',
  last_sync_at: null,
  last_error: null,
  stats: null,
  links: [
    {
      id: 'f1',
      tile_id: 't1',
      account_id: 'a1',
      settings: { calendar: 'https://cal/gigs/', name: 'Gigs', include_past: true, ...settings },
    },
  ],
});
const SAVED = { calendar: 'https://cal/gigs/', name: 'Gigs' };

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

describe('linked calendar: filter of a linked calendar', () => {
  it('starts from what is saved, sends the new filter and shows it saved', async () => {
    let current = feed({ include_past: false, title_filter: 'Concert' });
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/connectors/calendar/accounts' && method === 'GET')
        return json({ accounts: [current] });
      if (url.pathname === '/api/v1/connectors/calendar/links/f1/settings' && method === 'PATCH') {
        sent.push(body);
        current = feed(body as object);
        return json({ link: current.links[0] });
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(ConnectorLinks, { props: { connector: 'calendar', tile: { id: 't1' } as Tile } });
    await user.click(await screen.findByRole('button', { name: /Settings/ }));
    const input = screen.getByLabelText('Only if the title contains…');
    expect(input).toHaveValue('Concert');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    await user.clear(input);
    await user.type(input, '  Opéra ');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual([{ ...SAVED, include_past: true, title_filter: 'Opéra' }]));
    // The editor closes once it is saved.
    await waitFor(() => expect(screen.queryByLabelText('Only if the title contains…')).toBeNull());
  });

  it('sends no filter when it is emptied, and can be cancelled', async () => {
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/connectors/calendar/accounts' && method === 'GET')
        return json({ accounts: [feed({ title_filter: 'x' })] });
      if (url.pathname === '/api/v1/connectors/calendar/links/f1/settings') {
        sent.push(body);
        return json({ link: feed().links[0] });
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(ConnectorLinks, { props: { connector: 'calendar', tile: { id: 't1' } as Tile } });
    const open = await screen.findByRole('button', { name: /Settings/ });
    await user.click(open);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Only if the title contains…')).toBeNull();
    await user.click(open);
    await user.clear(screen.getByLabelText('Only if the title contains…'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual([{ ...SAVED, include_past: true, title_filter: '' }]));
  });
});
