import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import ReadEvery from '../components/ReadEvery.svelte';
import { sync } from '../../lib/sync/sync.svelte';
import { toasts } from '../../lib/state.svelte';
import { FakeServer, json } from '../../test/server';

let server: FakeServer;
let sent: { method: string; path: string; body: unknown }[];
let schedules: { kind: string; every_min: number }[];
let refuse = false;

beforeEach(() => {
  server = new FakeServer();
  server.install();
  sent = [];
  schedules = [];
  refuse = false;
  sync.mode = 'server';
  sync.user = { id: 'u1', display_name: 'Alex' };
  server.handlers.push(({ url, method, body }) => {
    if (!url.pathname.startsWith('/api/v1/schedules')) return undefined;
    if (method === 'GET') return json({ schedules });
    sent.push({ method, path: url.pathname, body });
    return refuse ? json({ error: 'refused' }, 400) : json({ every_min: (body as { every_min: number }).every_min });
  });
});

afterEach(() => {
  sync.mode = 'solo';
  sync.user = null;
  toasts.list = [];
});

describe('ReadEvery', () => {
  it('shows the rhythm chosen for the kind of source, and changes it', async () => {
    schedules = [{ kind: 'forge', every_min: 180 }];
    const user = userEvent.setup();
    render(ReadEvery, { props: { kind: 'forge' } });
    const select = await screen.findByRole('combobox');
    expect(select).toHaveDisplayValue('every 3 h');
    await user.selectOptions(select, 'once a day');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: 'PUT', path: '/api/v1/schedules/forge', body: { every_min: 1440 } });
    await user.selectOptions(select, 'at the usual rhythm');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toEqual({ every_min: null });
  });

  it('goes back to what was chosen when the server refuses', async () => {
    schedules = [{ kind: 'steam', every_min: 60 }];
    refuse = true;
    const user = userEvent.setup();
    render(ReadEvery, { props: { kind: 'steam' } });
    const select = await screen.findByRole('combobox');
    await user.selectOptions(select, 'every 4 h');
    await waitFor(() => expect(toasts.list.some((x) => x.text === 'refused')).toBe(true));
    expect(select).toHaveDisplayValue('every 1 h');
  });

  it('stays out when the server does not know schedules', async () => {
    server.handlers.unshift(({ url }) =>
      url.pathname === '/api/v1/schedules' ? json({ error: 'no' }, 404) : undefined,
    );
    render(ReadEvery, { props: { kind: 'forge' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
