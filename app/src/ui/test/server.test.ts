/** Screens of the app served by a LifeLog server: sign-in, account, tokens, linked calendars. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { goTo, loadApp } from '../../test/app.svelte';
import { FakeServer, json } from '../../test/server';
import type { Api } from '../../lib/db/api';
import type { TrackerInput } from '../../lib/types';

vi.mock('../../lib/sync/webauthn', () => ({
  supported: () => true,
  get: vi.fn(async () => ({ id: 'cred' })),
  create: vi.fn(async () => ({ id: 'cred' })),
}));

const base: TrackerInput = {
  name: 'Shows',
  icon: '🎸',
  color: null,
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};
const passkey = {
  id: 'p1',
  kind: 'passkey' as const,
  provider: 'passkey',
  label: 'Phone',
  created_at: '2026-11-01T10:00:00Z',
  last_used_at: null,
};
const oidc = {
  id: 'o1',
  kind: 'oidc' as const,
  provider: 'authelia',
  label: 'alex@example.org',
  created_at: '2026-11-02T10:00:00Z',
  last_used_at: null,
};

let server: FakeServer;

beforeEach(() => {
  server = new FakeServer();
  server.install();
  vi.stubGlobal('confirm', () => true);
});

const fold = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}`) });

describe('sign-in', () => {
  it('shows the login screen with every way in', async () => {
    server.user = null;
    await loadApp();
    expect(await screen.findByText('LifeLog server')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Sign in with Authelia/ })).toHaveAttribute(
      'href',
      '/auth/oidc/authelia/start',
    );
    expect(screen.getByRole('button', { name: /Sign in with a passkey/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create an account with a passkey' })).toBeInTheDocument();
  });

  it('signs in with a passkey', async () => {
    const user = userEvent.setup();
    server.user = null;
    server.handlers.push(({ url }) => {
      if (url.pathname === '/auth/passkey/login/start') return json({ key: 'k', options: { publicKey: {} } });
      if (url.pathname === '/auth/passkey/login/finish') {
        server.user = { id: 'u1', display_name: 'Alex' };
        return json(null, 204);
      }
    });
    const m = await loadApp();
    await user.click(await screen.findByRole('button', { name: /Sign in with a passkey/ }));
    await waitFor(() => expect(m.sync.user?.id).toBe('u1'));
    expect(await screen.findByRole('heading', { name: /LifeLog/ })).toBeInTheDocument();
  });

  it('creates an account with a passkey', async () => {
    const user = userEvent.setup();
    server.user = null;
    let name: unknown;
    server.handlers.push(({ url, body }) => {
      if (url.pathname === '/auth/passkey/register/start') {
        name = (body as { display_name: string }).display_name;
        return json({ key: 'k', options: { publicKey: {} } });
      }
      if (url.pathname === '/auth/passkey/register/finish') {
        server.user = { id: 'u2', display_name: 'Sam' };
        return json(null, 204);
      }
    });
    const m = await loadApp();
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Sam');
    await user.click(screen.getByRole('button', { name: 'Create an account with a passkey' }));
    await waitFor(() => expect(m.sync.user?.id).toBe('u2'));
    expect(name).toBe('Sam');
  });

  it('shows a sign-in error, but not a cancelled passkey', async () => {
    const user = userEvent.setup();
    server.user = null;
    let reply = json({ error: 'Unknown passkey' }, 400);
    server.handlers.push(({ url }) => (url.pathname === '/auth/passkey/login/start' ? reply : undefined));
    await loadApp('#/?auth_error=Provider%20refused');
    expect(await screen.findByText('Provider refused')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Sign in with a passkey/ }));
    expect(await screen.findByText('Unknown passkey')).toBeInTheDocument();
    expect(screen.queryByText('Provider refused')).not.toBeInTheDocument();

    reply = json({ error: 'NotAllowedError: cancelled' }, 400);
    await user.click(screen.getByRole('button', { name: /Sign in with a passkey/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Sign in with a passkey/ })).toBeEnabled());
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
  });

  it('shows the about page without signing in', async () => {
    server.user = null;
    await loadApp('#/about');
    expect(await screen.findByRole('link', { name: /GitHub/ })).toBeInTheDocument();
  });
});

describe('account', () => {
  async function openAccount(arrange?: (api: Api) => void) {
    server.identities = [passkey, oidc];
    const m = await loadApp('#/settings', arrange);
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Account and sync/ }));
    return m;
  }

  it('shows the account, its sign-in methods and the sync state', async () => {
    const user = userEvent.setup();
    const m = await openAccount();
    expect(screen.getByText('Signed in: Alex')).toBeInTheDocument();
    expect(screen.getByText(/Phone/)).toBeInTheDocument();
    expect(screen.getByText(/Authelia · alex@example.org/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Last sync/)).toBeInTheDocument());

    m.sync.online = false;
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    m.sync.status = 'error';
    m.sync.error = 'boom';
    expect(await screen.findByText('Sync failed: boom')).toBeInTheDocument();
    m.sync.status = 'idle';
    m.sync.online = true;
    m.sync.lastSyncAt = null;
    expect(await screen.findByText('Never synced')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(m.sync.lastSyncAt).not.toBeNull());
  });

  it('adds a passkey and removes a sign-in method', async () => {
    const user = userEvent.setup();
    const deleted: string[] = [];
    server.handlers.push(({ url, method }) => {
      if (url.pathname === '/auth/passkey/register/start') return json({ key: 'k', options: { publicKey: {} } });
      if (url.pathname === '/auth/passkey/register/finish') {
        server.identities.push({ ...passkey, id: 'p2', label: 'Laptop' });
        return json(null, 204);
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/v1/identities/')) {
        const id = url.pathname.split('/').pop()!;
        deleted.push(id);
        server.identities = server.identities.filter((i) => i.id !== id);
        return json(null, 204);
      }
    });
    await openAccount();
    await user.click(screen.getByRole('button', { name: /Add a passkey/ }));
    expect(await screen.findByText(/Laptop/)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    await waitFor(() => expect(deleted).toEqual(['p1']));
    await waitFor(() => expect(screen.queryByText(/Phone/)).not.toBeInTheDocument());
  });

  it('offers the providers not linked yet', async () => {
    server.health!.auth.oidc.push({ id: 'google', name: 'Google' });
    await openAccount();
    expect(screen.getByRole('link', { name: '＋ Google' })).toHaveAttribute('href', '/auth/oidc/google/start');
    expect(screen.queryByRole('link', { name: '＋ Authelia' })).not.toBeInTheDocument();
  });

  it('creates and revokes tokens', async () => {
    const user = userEvent.setup();
    let tokens: unknown[] = [];
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/tokens' && method === 'GET') return json({ tokens });
      if (url.pathname === '/api/v1/tokens' && method === 'POST') {
        const b = body as { name: string; scope: string; tracker_id: string | null };
        tokens = [
          ...tokens,
          {
            id: `t${tokens.length}`,
            name: b.name,
            scope: b.scope,
            tracker_id: b.tracker_id,
            created_at: '2026-11-01T00:00:00Z',
            last_used_at: tokens.length ? '2026-11-02T00:00:00Z' : null,
          },
        ];
        return json(
          b.scope === 'webhook'
            ? { secret: 's3cret', webhook_url: 'https://h/hooks/abc' }
            : { secret: 's3cret', webhook_url: null },
        );
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/v1/tokens/')) {
        tokens = [];
        return json(null, 204);
      }
    });
    await openAccount((api) => {
      const tr = api.saveTracker({ ...base }, []);
      tokens = [
        {
          id: 'h0',
          name: 'Shortcut',
          scope: 'webhook',
          tracker_id: tr.id,
          created_at: '2026-11-01T00:00:00Z',
          last_used_at: null,
        },
      ];
    });
    expect(await screen.findByText(/Webhook for one tracker · Shows/)).toBeInTheDocument();
    expect(screen.getByText('Never used')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Script');
    await user.click(screen.getByRole('button', { name: 'New token' }));
    expect(await screen.findByText('Authorization: Bearer s3cret')).toBeInTheDocument();
    expect(screen.getByText(/· Add events/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Export');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Portée' }), 'export:read');
    await user.click(screen.getByRole('button', { name: 'New token' }));
    expect(await screen.findByText(/· Read and export/)).toBeInTheDocument();
    expect(screen.getAllByText(/Last used/)).not.toHaveLength(0);

    await user.click(screen.getAllByRole('button', { name: 'Revoke' })[0]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument());
  });

  it('signs out', async () => {
    const user = userEvent.setup();
    const m = await openAccount();
    expect(fold('Account and sync')).toHaveTextContent('Alex');
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(m.sync.user).toBeNull());
  });

  it('shows the sync state on the home screen', async () => {
    const m = await loadApp('#/', (api) => void api.saveTracker({ ...base }, []));
    await waitFor(() => expect(m.sync.lastSyncAt).not.toBeNull());
    const badge = await screen.findByTitle(/Last sync/);
    m.sync.status = 'syncing';
    await waitFor(() => expect(badge).toHaveAttribute('title', 'Syncing…'));
    m.sync.status = 'error';
    m.sync.error = 'x';
    await waitFor(() => expect(badge).toHaveAttribute('title', 'Sync failed: x'));
    m.sync.status = 'idle';
    m.sync.online = false;
    await waitFor(() => expect(badge).toHaveAttribute('title', 'Offline'));
    m.sync.online = true;
    m.sync.lastSyncAt = null;
    await waitFor(() => expect(badge).toHaveAttribute('title', 'Never synced'));
  });
});

describe('linked calendars', () => {
  interface Feed {
    id: string;
    tracker_id: string;
    kind: 'link' | 'caldav';
    name: string;
    hint: string;
    icon?: string | null;
    last_sync_at: string | null;
    last_error: string | null;
    stats: { upcoming: number; past: number; erased?: number } | null;
  }
  let feeds: Feed[];
  let looks: unknown[];
  let reimported: string[];
  let linked: unknown[];
  let calAdded: unknown[];
  let calAccounts: { id: string; server: string; username: string; hint: string; created_at: string }[];
  const twoCalendars = [
    { url: 'https://dav/1', name: 'Home', color: '#f00' },
    { url: 'https://dav/2', name: 'Work', color: null },
  ];
  const preview = {
    name: 'Gigs',
    total: 3,
    upcoming: 1,
    past: 2,
    first_at: '2025-01-01T20:00:00Z',
    next: [
      { title: 'Big show', location: 'Arena', start: '2027-01-01T20:00:00Z', end: null, all_day: false },
      { title: 'Festival', location: null, start: '2027-02-01', end: null, all_day: true },
    ],
  };

  beforeEach(() => {
    feeds = [];
    linked = [];
    calAccounts = [];
    calAdded = [];
    looks = [];
    reimported = [];
    server.handlers.push(({ url, method, body }) => {
      const p = url.pathname;
      if (p === '/api/v1/calendars' && method === 'GET') return json({ calendars: feeds });
      if (p === '/api/v1/calendars/preview') return json(preview);
      if (p === '/api/v1/caldav-accounts' && method === 'GET') return json({ accounts: calAccounts });
      if (p === '/api/v1/caldav-accounts') {
        const b = body as { server: string; username: string };
        calAdded.push(b);
        const account = {
          id: `c${calAccounts.length}`,
          server: b.server,
          username: b.username,
          hint: `${b.username} · dav`,
          created_at: '',
        };
        calAccounts.push(account);
        return json(
          {
            account,
            calendars: b.username === 'one' ? [{ url: 'https://dav/1', name: 'Only', color: null }] : twoCalendars,
          },
          201,
        );
      }
      if (/\/api\/v1\/caldav-accounts\/c\d+\/calendars/.test(p)) return json({ calendars: twoCalendars });
      if (p === '/api/v1/calendars' && method === 'POST') {
        const b = body as { tracker_id: string; name: string; source: { kind: 'link' | 'caldav' } };
        linked.push(b);
        feeds.push({
          id: `f${feeds.length}`,
          tracker_id: b.tracker_id,
          kind: b.source.kind,
          name: b.name,
          hint: 'hint',
          last_sync_at: null,
          last_error: null,
          stats: null,
        });
        return json({ ok: true });
      }
      if (method === 'PATCH' && /\/api\/v1\/calendars\/f\d+$/.test(p)) {
        const b = body as { name: string | null; icon: string | null };
        looks.push(b);
        feeds = feeds.map((f) => ({ ...f, name: b.name ?? f.name, icon: b.icon }));
        return json({ calendar: feeds[0] });
      }
      if (/\/api\/v1\/calendars\/f\d+\/reimport/.test(p)) {
        reimported.push(p);
        return json({ ok: true });
      }
      if (/\/api\/v1\/calendars\/f\d+\/sync/.test(p)) {
        feeds = feeds.map((f) => ({ ...f, last_sync_at: new Date().toISOString(), stats: { upcoming: 1, past: 2 } }));
        return json({ ok: true });
      }
      if (method === 'DELETE' && p.startsWith('/api/v1/calendars/')) {
        feeds = [];
        return json(null, 204);
      }
    });
  });

  async function openCalendar() {
    let id = '';
    const m = await loadApp('#/', (api) => void (id = api.saveTracker({ ...base }, []).id));
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit`);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^External data/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: '📆 Calendar' }));
    return { ...m, id };
  }

  it('links a public calendar, syncs and unlinks it', async () => {
    const user = userEvent.setup();
    const m = await openCalendar();
    await user.click(screen.getByRole('button', { name: /Where to find this address/ }));
    expect(screen.getByText(/turn on Public Calendar/)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Calendar address' }), 'webcal://p01.icloud.com/x');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
    expect(screen.getByText('Big show')).toBeInTheDocument();
    expect(screen.getByText(/all day/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Link the calendar' }));
    expect(await screen.findByText('Calendar “Gigs” linked')).toBeInTheDocument();
    expect(linked).toEqual([
      expect.objectContaining({
        tracker_id: m.id,
        name: 'Gigs',
        source: { kind: 'link', url: 'webcal://p01.icloud.com/x' },
        settings: { include_past: true, title_filter: '' },
      }),
    ]);
    expect(screen.getByText('Not read yet')).toBeInTheDocument();
    expect(fold('External data')).toHaveTextContent('Gigs');

    await user.click(screen.getByRole('button', { name: '🔄 Sync now' }));
    expect(await screen.findByText(/1 upcoming, 2 past/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '＋ Add a source' }));
    await user.click(screen.getByRole('button', { name: 'Unlink' }));
    expect(await screen.findByText('Calendar unlinked')).toBeInTheDocument();
  });

  it('adds a CalDAV account and links one of its calendars', async () => {
    const user = userEvent.setup();
    await openCalendar();
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    expect(screen.getByText(/it is kept in Settings/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Other/ }));
    await user.type(screen.getByRole('textbox', { name: 'CalDAV server address' }), 'https://cloud.example.org/dav');
    await user.click(screen.getByRole('button', { name: 'iCloud' }));
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'me@icloud.com');
    await user.type(screen.getByLabelText('App-specific password'), 'abcd-efgh');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByText('Account iCloud · me@icloud.com added: 2 calendars')).toBeInTheDocument();
    expect(calAdded).toEqual([
      { server: 'https://caldav.icloud.com/', username: 'me@icloud.com', password: 'abcd-efgh' },
    ]);
    await user.click(await screen.findByRole('button', { name: 'Work' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Also import past events/ }));
    await user.click(screen.getByRole('button', { name: 'Link the calendar' }));
    await waitFor(() => expect(linked).toHaveLength(1));
    expect(linked[0]).toMatchObject({
      name: 'Work',
      settings: { include_past: false },
      source: { kind: 'account', account: 'c0', calendar: 'https://dav/2', name: 'Work' },
    });
  });

  it('picks the only calendar of an account by itself', async () => {
    const user = userEvent.setup();
    await openCalendar();
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'one');
    await user.type(screen.getByLabelText('App-specific password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
  });

  it('reuses an account of the settings', async () => {
    const user = userEvent.setup();
    calAccounts = [
      {
        id: 'c0',
        server: 'https://caldav.icloud.com/',
        username: 'me@icloud.com',
        hint: 'me@icloud.com · caldav.icloud.com',
        created_at: '',
      },
    ];
    await openCalendar();
    // The only account: its calendars come right away.
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    expect(await screen.findByRole('button', { name: 'iCloud · me@icloud.com' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(await screen.findByRole('button', { name: 'Home' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
    // Another one can be added, or not.
    await user.click(screen.getByRole('button', { name: '＋ New account' }));
    expect(screen.getByText(/The new account joins/)).toBeInTheDocument();
    await user.click(within(document.querySelector('.cal') as HTMLElement).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'iCloud · me@icloud.com' }));
    await user.click(await screen.findByRole('button', { name: 'Home' }));
    await user.click(await screen.findByRole('button', { name: 'Link the calendar' }));
    await waitFor(() => expect(linked).toHaveLength(1));
    expect(linked[0]).toMatchObject({ source: { kind: 'account', account: 'c0', calendar: 'https://dav/1' } });
  });

  it('shows why an account is refused', async () => {
    const user = userEvent.setup();
    server.handlers.unshift(({ url, method }) =>
      url.pathname === '/api/v1/caldav-accounts' && method === 'POST'
        ? json({ error: 'accès refusé' }, 400)
        : undefined,
    );
    await openCalendar();
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'me');
    await user.type(screen.getByLabelText('App-specific password'), 'bad');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('accès refusé');
  });

  it('links a checked calendar when the form is saved', async () => {
    const user = userEvent.setup();
    const m = await openCalendar();
    await user.type(screen.getByRole('textbox', { name: 'Calendar address' }), 'https://example.org/cal.ics');
    await user.type(screen.getByRole('textbox', { name: 'Only if the title contains…' }), 'show');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(linked).toHaveLength(1));
    expect(linked[0]).toMatchObject({ name: 'example.org', settings: { title_filter: 'show' } });
    await waitFor(() => expect(m.router.route.name).toBe('dashboard'));
  });

  it('keeps the form open when linking fails', async () => {
    const user = userEvent.setup();
    server.handlers.unshift(({ url, method }) =>
      url.pathname === '/api/v1/calendars' && method === 'POST'
        ? json({ error: 'calendar unreachable' }, 502)
        : undefined,
    );
    const m = await openCalendar();
    await user.type(screen.getByRole('textbox', { name: 'Calendar address' }), 'https://example.org/cal.ics');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('calendar unreachable');
    expect(m.router.route.name).toBe('edit');
  });

  it('lists CalDAV accounts in the settings, with the calendars they feed', async () => {
    const user = userEvent.setup();
    let id = '';
    calAccounts = [
      {
        id: 'c0',
        server: 'https://caldav.icloud.com/',
        username: 'me@icloud.com',
        hint: 'me@icloud.com · caldav.icloud.com',
        created_at: '',
      },
    ];
    server.handlers.unshift(({ url, method }) => {
      if (url.pathname === '/api/v1/caldav-accounts/c0' && method === 'DELETE') {
        calAccounts = [];
        feeds = [];
        return json(null, 204);
      }
    });
    const m = await loadApp('#/settings', (api) => {
      id = api.saveTracker({ ...base }, []).id;
      feeds = [
        {
          id: 'f0',
          tracker_id: id,
          kind: 'caldav',
          account_id: 'c0',
          name: 'Home',
          hint: 'h',
          last_sync_at: null,
          last_error: null,
          stats: null,
        } as Feed,
      ];
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    const row = (await screen.findByText('iCloud · me@icloud.com')).closest('li') as HTMLElement;
    expect(within(row).getByText(/Shows · Home/)).toBeInTheDocument();

    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    await user.click(within(row).getByRole('button', { name: 'Source settings' }));
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('The password is forgotten and these trackers stop following its calendars: Shows'),
    );
    await waitFor(() => expect(screen.queryByText('iCloud · me@icloud.com')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '＋ Add an account' }));
    await user.click(screen.getByRole('button', { name: /^📆 Calendar/ }));
    await user.click(screen.getByRole('button', { name: /^Other/ }));
    await user.type(screen.getByRole('textbox', { name: 'CalDAV server address' }), 'https://cloud.example.org/dav');
    await user.type(screen.getByRole('textbox', { name: 'Username' }), 'alex');
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByText('Account alex · dav added: 2 calendars')).toBeInTheDocument();
    expect(await screen.findByText('alex · dav')).toBeInTheDocument();
    expect(screen.getByText('Feeds no tracker yet')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('names a calendar, gives it an icon, and reimports it', async () => {
    const user = userEvent.setup();
    feeds = [
      {
        id: 'f0',
        tracker_id: '',
        kind: 'link',
        name: 'Gigs',
        hint: 'p01.icloud.com/…',
        last_sync_at: '2026-11-28T10:00:00Z',
        last_error: null,
        stats: { upcoming: 1, past: 4, erased: 2 },
      },
    ];
    let id = '';
    const m = await loadApp('#/', (api) => void (id = api.saveTracker({ ...base }, []).id));
    feeds[0].tracker_id = id;
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit`);
    await user.click(await screen.findByRole('button', { name: /^External data/ }));
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    expect(await screen.findByText(/2 events erased for good, which the server remembers/)).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: /Name and icon/ }));
    const look = within(document.querySelector('.look') as HTMLElement);
    const name = look.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Concerts');
    await user.type(look.getByRole('textbox', { name: 'Icon' }), '🎸');
    await user.click(look.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Source updated')).toBeInTheDocument();
    expect(looks).toEqual([]); // set in the app's own table, which syncs
    expect(await screen.findByText('Concerts')).toBeInTheDocument();
    expect(screen.getAllByText('🎸').length).toBeGreaterThan(0);

    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await user.click(screen.getByRole('button', { name: /Purge and reimport/ }));
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('Purge and reimport Concerts?'));
    expect(reimported).toEqual([]);
    vi.stubGlobal('confirm', () => true);
    await user.click(screen.getByRole('button', { name: /Purge and reimport/ }));
    expect(await screen.findByText('Concerts reimported')).toBeInTheDocument();
    expect(reimported).toEqual(['/api/v1/calendars/f0/reimport']);
    vi.unstubAllGlobals();
  });

  it('shows a feed error', async () => {
    feeds = [
      {
        id: 'f0',
        tracker_id: '',
        kind: 'caldav',
        name: 'Home',
        hint: 'me@icloud.com',
        last_sync_at: '2026-11-28T10:00:00Z',
        last_error: 'Wrong password',
        stats: { upcoming: 0, past: 4 },
      },
    ];
    let id = '';
    const m = await loadApp('#/', (api) => void (id = api.saveTracker({ ...base }, []).id));
    feeds[0].tracker_id = id;
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit`);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^External data/ }));
    await userEvent.setup().click(screen.getByRole('button', { name: '📆 Calendar' }));
    expect(screen.getByText('Wrong password')).toBeInTheDocument();
    expect(screen.getByText(/Read/)).toBeInTheDocument();
    within(document.body);
  });
});

describe('tracker webhooks', () => {
  interface Hook {
    id: string;
    name: string;
    scope: string;
    tracker_id: string | null;
    last_used_at: string | null;
  }
  let hooks: Hook[];
  let made: { name: string; scope: string; tracker_id: string }[];

  beforeEach(() => {
    hooks = [];
    made = [];
    server.handlers.push(({ url, method, body }) => {
      if (url.pathname === '/api/v1/tokens' && method === 'GET') return json({ tokens: hooks });
      if (url.pathname === '/api/v1/tokens' && method === 'POST') {
        const b = body as { name: string; scope: string; tracker_id: string };
        made.push(b);
        hooks = [...hooks, { id: `h${hooks.length}`, ...b, last_used_at: null }];
        return json({ secret: 's', webhook_url: 'https://h/hooks/abc' });
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/v1/tokens/')) {
        hooks = hooks.filter((h) => !url.pathname.endsWith(`/${h.id}`));
        return json(null, 204);
      }
    });
  });

  async function openHooks(input: TrackerInput, existing: (id: string) => Hook[] = () => []) {
    let id = '';
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker(input, []).id;
      hooks = existing(id);
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit`);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Webhook/ }));
    return { ...m, id };
  }

  it('lists, creates, copies and revokes the webhooks of a tracker', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    const { id } = await openHooks({ ...base }, (id) => [
      { id: 'h0', name: 'NFC tag', scope: 'webhook', tracker_id: id, last_used_at: '2026-11-02T10:00:00Z' },
      { id: 'x', name: 'Other', scope: 'webhook', tracker_id: 'someone-else', last_used_at: null },
      { id: 'y', name: 'Export', scope: 'export:read', tracker_id: null, last_used_at: null },
    ]);
    expect(await screen.findByText('NFC tag', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText(/Last used/)).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
    expect(fold('Webhook')).toHaveTextContent('NFC tag');

    await user.click(screen.getByRole('button', { name: /Create a webhook/ }));
    expect(await screen.findByText('curl -X POST https://h/hooks/abc')).toBeInTheDocument();
    expect(screen.getByText(/-d '\{"note": "…"\}'/)).toBeInTheDocument();
    expect(made).toEqual([{ name: 'Webhook', scope: 'webhook', tracker_id: id }]);
    // After user-event's own clipboard stub.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: /Copy the address/ }));
    expect(writeText).toHaveBeenCalledWith('https://h/hooks/abc');
    expect(await screen.findByText('Address copied')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('curl -X POST https://h/hooks/abc')).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Name (optional)'), 'Home Assistant');
    await user.click(screen.getByRole('button', { name: /Create a webhook/ }));
    await waitFor(() => expect(made.at(-1)?.name).toBe('Home Assistant'));

    await user.click(
      within(screen.getByText('NFC tag', { selector: 'strong' }).closest('li')!).getByRole('button', {
        name: 'Revoke',
      }),
    );
    await waitFor(() => expect(screen.queryByText('NFC tag', { selector: 'strong' })).not.toBeInTheDocument());
  });

  it('shows start, stop and toggle commands for a period tracker', async () => {
    const user = userEvent.setup();
    await openHooks({ ...base, span: 1 });
    await user.click(await screen.findByRole('button', { name: /Create a webhook/ }));
    expect(await screen.findByText('curl -X POST "https://h/hooks/abc?action=start"')).toBeInTheDocument();
    expect(screen.getByText('curl -X POST "https://h/hooks/abc?action=stop"')).toBeInTheDocument();
    expect(screen.getByText('curl -X POST "https://h/hooks/abc?action=toggle"')).toBeInTheDocument();
  });

  it('keeps the webhook when the revoke is not confirmed, and reports a refused creation', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('confirm', () => false);
    await openHooks({ ...base }, (id) => [
      { id: 'h0', name: 'NFC tag', scope: 'webhook', tracker_id: id, last_used_at: null },
    ]);
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('NFC tag', { selector: 'strong' })).toBeInTheDocument();
    server.handlers.unshift(({ url, method }) =>
      url.pathname === '/api/v1/tokens' && method === 'POST' ? json({ error: 'Too many webhooks' }, 400) : undefined,
    );
    await user.click(screen.getByRole('button', { name: /Create a webhook/ }));
    expect(await screen.findByText(/Too many webhooks/)).toBeInTheDocument();
  });

  it('needs the server', async () => {
    server.user = null;
    server.health = null;
    let id = '';
    await loadApp('#/', (api) => void (id = api.saveTracker({ ...base }, []).id));
    goTo(`#/t/${id}/edit`);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Webhook/ }));
    expect(screen.getByText(/Webhooks go through the server/)).toBeInTheDocument();
  });
});

describe('outgoing webhooks', () => {
  type Out = Record<string, unknown> & { id: string; tracker_id: string; name: string; enabled: boolean };
  let outs: Out[];
  let sent: { method: string; path: string; body: Record<string, unknown> }[];
  const at = '2026-11-30T19:00:00Z';
  const out = (over: Partial<Out> & { id: string; tracker_id: string; name: string }): Out => ({
    url: 'https://n8n.example.org/webhook/x',
    format: 'json',
    events: ['entry.created'],
    include_note: false,
    enabled: true,
    last_attempt_at: null,
    last_status: null,
    failing_since: null,
    next_retry_at: null,
    ...over,
  });

  beforeEach(() => {
    outs = [];
    sent = [];
    server.handlers.push(({ url, method, body }) => {
      const p = url.pathname;
      if (!p.startsWith('/api/v1/outhooks')) return;
      if (method !== 'GET') sent.push({ method, path: p, body: (body ?? {}) as Record<string, unknown> });
      if (p === '/api/v1/outhooks' && method === 'GET') return json({ hooks: outs });
      if (p === '/api/v1/outhooks' && method === 'POST') {
        const b = body as Out;
        outs = [...outs, out({ ...b, id: `o${outs.length}` })];
        return json({ hook: outs.at(-1), secret: b.format === 'json' ? 'whsec_abc' : null }, 201);
      }
      const id = p.split('/')[4];
      if (p.endsWith('/deliveries')) {
        return json({
          deliveries:
            id === 'o1'
              ? [
                  { id: 'd1', event: 'entry.created', at, status: 502, duration_ms: 300, error: null, attempt: 2 },
                  {
                    id: 'd2',
                    event: 'test',
                    at,
                    status: null,
                    duration_ms: null,
                    error: 'connexion impossible',
                    attempt: 1,
                  },
                ]
              : [],
        });
      }
      if (p.endsWith('/test')) {
        return json({
          id: 'd9',
          event: 'test',
          at,
          status: id === 'o0' ? 200 : 500,
          duration_ms: 12,
          error: null,
          attempt: 1,
        });
      }
      if (method === 'PATCH') {
        outs = outs.map((o) =>
          o.id === id
            ? { ...o, ...(body as object), ...((body as { enabled?: boolean }).enabled ? { failing_since: null } : {}) }
            : o,
        );
        return json({ hook: outs.find((o) => o.id === id), secret: null });
      }
      if (method === 'DELETE') {
        outs = outs.filter((o) => o.id !== id);
        return json(null, 204);
      }
    });
  });

  async function openOut(input: TrackerInput, existing: (id: string) => Out[] = () => []) {
    let id = '';
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker(input, []).id;
      outs = existing(id);
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit?fold=webhook`);
    await screen.findByRole('heading', { name: /Send/ });
    return { ...m, id };
  }

  const card = (name: string) => screen.getByText(name, { selector: 'strong' }).closest('.hook') as HTMLElement;
  const form = () => within(document.querySelector('.form') as HTMLElement);

  it('lists the senders of a tracker with where each stands', async () => {
    const user = userEvent.setup();
    await openOut({ ...base }, (id) => [
      out({
        id: 'o0',
        tracker_id: id,
        name: 'Discord',
        format: 'discord',
        url: 'https://discord.com/api/webhooks/1/secret',
        last_attempt_at: at,
        last_status: 204,
      }),
      out({
        id: 'o1',
        tracker_id: id,
        name: 'n8n',
        include_note: true,
        events: ['entry.created', 'entry.updated'],
        last_attempt_at: at,
        failing_since: at,
        next_retry_at: at,
      }),
      out({ id: 'o2', tracker_id: id, name: 'ntfy', format: 'ntfy', enabled: false, failing_since: at }),
      out({ id: 'o3', tracker_id: id, name: 'Paused', enabled: false }),
      out({ id: 'o4', tracker_id: id, name: 'Fresh' }),
      out({ id: 'o5', tracker_id: 'other', name: 'Elsewhere' }),
    ]);
    expect(await screen.findByText('Discord', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByText('Elsewhere')).not.toBeInTheDocument();
    expect(fold('Webhooks')).toHaveTextContent('sends: Discord, n8n, ntfy, Paused, Fresh');
    expect(within(card('Discord')).getByText('discord.com/api/webhooks/…')).toBeInTheDocument();
    expect(within(card('Discord')).getByText(/✅ Last sent on .* \(204\)/)).toBeInTheDocument();
    expect(within(card('n8n')).getByText('New entry · Entry edited · with the note')).toBeInTheDocument();
    expect(within(card('n8n')).getByText(/⚠️ Failing since .*, next try on/)).toBeInTheDocument();
    expect(within(card('ntfy')).getByText(/⛔ Turned off: failing since/)).toBeInTheDocument();
    expect(within(card('Paused')).getByText('⏸️ Paused')).toBeInTheDocument();
    expect(within(card('Fresh')).getByText('🆕 Not used yet')).toBeInTheDocument();

    // History: open, close, and empty.
    await user.click(within(card('n8n')).getByRole('button', { name: 'History' }));
    expect(await within(card('n8n')).findByText(/Entry created|New entry · try 2/)).toBeInTheDocument();
    expect(within(card('n8n')).getByText('connexion impossible')).toBeInTheDocument();
    expect(within(card('n8n')).getByText('502 · 300 ms')).toBeInTheDocument();
    await user.click(within(card('n8n')).getByRole('button', { name: 'History' }));
    expect(within(card('n8n')).queryByText('connexion impossible')).not.toBeInTheDocument();
    await user.click(within(card('Discord')).getByRole('button', { name: 'History' }));
    expect(await within(card('Discord')).findByText('Nothing sent yet.')).toBeInTheDocument();

    // Test: it worked, or not (with the history open, it refreshes).
    await user.click(within(card('Discord')).getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Test received (200)')).toBeInTheDocument();
    await user.click(within(card('n8n')).getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('The test failed: 500')).toBeInTheDocument();

    // Back on.
    await user.click(within(card('ntfy')).getByRole('button', { name: /Turn back on/ }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual({ method: 'PATCH', path: '/api/v1/outhooks/o2', body: { enabled: true } }),
    );
    expect(await within(card('ntfy')).findByRole('button', { name: 'Test' })).toBeInTheDocument();
  });

  it('adds a signed JSON sender and shows its secret once', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    const { id } = await openOut({ ...base });
    await user.click(screen.getByRole('button', { name: /Send to an address/ }));
    const add = screen.getByRole('button', { name: 'Add' });
    expect(add).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: 'Address' }), 'https://n8n.example.org/webhook/x');
    expect(add).toBeEnabled();
    // At least one moment.
    await user.click(screen.getByRole('checkbox', { name: 'New entry' }));
    expect(add).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'New entry' }));
    await user.click(screen.getByRole('checkbox', { name: 'Entry deleted' }));
    await user.click(screen.getByRole('checkbox', { name: 'Include the note' }));
    await user.click(add);
    await waitFor(() => expect(sent.at(-1)?.method).toBe('POST'));
    expect(sent.at(-1)!.body).toEqual({
      name: 'Sender',
      url: 'https://n8n.example.org/webhook/x',
      format: 'json',
      events: ['entry.created', 'entry.deleted'],
      include_note: true,
      tracker_id: id,
      lang: 'en',
    });
    expect(await screen.findByText('whsec_abc')).toBeInTheDocument();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: /Copy the secret/ }));
    expect(writeText).toHaveBeenCalledWith('whsec_abc');
    expect(await screen.findByText('Secret copied')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('whsec_abc')).not.toBeInTheDocument();
    expect(screen.getByText('Sender', { selector: 'strong' })).toBeInTheDocument();
  });

  it('picks the format from a pasted address, and the period moments', async () => {
    const user = userEvent.setup();
    await openOut({ ...base, span: 1 });
    await user.click(screen.getByRole('button', { name: /Send to an address/ }));
    expect(screen.getByRole('checkbox', { name: 'Period started' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Period ended' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'New entry' })).not.toBeChecked();
    await user.type(screen.getByRole('textbox', { name: 'Address' }), 'https://ntfy.sh/alex');
    expect(screen.getByRole('button', { name: 'ntfy' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/A notification on your phone/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discord' }));
    expect(screen.getByText(/Channel settings/)).toBeInTheDocument();
    await user.type(form().getByRole('textbox', { name: 'Name' }), 'Famille');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Famille', { selector: 'strong' })).toBeInTheDocument();
    expect(sent.at(-1)!.body).toMatchObject({
      format: 'discord',
      events: ['span.started', 'span.stopped'],
      name: 'Famille',
    });
    // No secret for a chat format.
    expect(screen.queryByText(/Signing secret/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Send to an address/ }));
    await user.click(form().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
  });

  it('edits, pauses and deletes a sender', async () => {
    const user = userEvent.setup();
    await openOut({ ...base }, (id) => [
      out({ id: 'o0', tracker_id: id, name: 'n8n', last_attempt_at: at, last_status: 200 }),
    ]);
    await screen.findByText('n8n', { selector: 'strong' });
    await user.click(within(card('n8n')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Edit sender')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('https://n8n.example.org/webhook/x');
    const name = form().getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Tableau');
    await user.click(form().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Tableau', { selector: 'strong' })).toBeInTheDocument();
    expect(sent.at(-1)).toMatchObject({ method: 'PATCH', path: '/api/v1/outhooks/o0', body: { name: 'Tableau' } });

    await user.click(within(card('Tableau')).getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: /Pause/ }));
    expect(await within(card('Tableau')).findByText('⏸️ Paused')).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({ method: 'PATCH', path: '/api/v1/outhooks/o0', body: { enabled: false } });

    vi.stubGlobal('confirm', () => false);
    await user.click(within(card('Tableau')).getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: /Delete/ }));
    expect(card('Tableau')).toBeInTheDocument();
    vi.stubGlobal('confirm', () => true);
    await user.click(screen.getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(screen.queryByText('Tableau', { selector: 'strong' })).not.toBeInTheDocument());
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/v1/outhooks/o0' });
  });

  it('reports what the server refuses', async () => {
    const user = userEvent.setup();
    await openOut({ ...base }, (id) => [out({ id: 'o0', tracker_id: id, name: 'n8n' })]);
    server.handlers.unshift(({ url, method }) => {
      if (url.pathname === '/api/v1/outhooks' && method === 'POST')
        return json({ error: 'adresse locale refusée' }, 400);
      if (url.pathname.endsWith('/deliveries')) return json({ error: 'boom' }, 500);
    });
    await screen.findByText('n8n', { selector: 'strong' });
    await user.click(within(card('n8n')).getByRole('button', { name: 'History' }));
    expect(await screen.findByText('boom')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Send to an address/ }));
    await user.type(screen.getByRole('textbox', { name: 'Address' }), 'http://127.0.0.1/x');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('adresse locale refusée')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });

  it('sums them up in the account settings, each with a way to its tracker', async () => {
    const user = userEvent.setup();
    let id = '';
    const m = await loadApp('#/settings', (api) => {
      id = api.saveTracker({ ...base }, []).id;
      outs = [
        out({ id: 'o0', tracker_id: id, name: 'Discord', format: 'discord', last_attempt_at: at, last_status: 204 }),
        out({ id: 'o1', tracker_id: id, name: 'n8n', enabled: false, failing_since: at }),
      ];
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    expect(await screen.findByText(/· Discord · Shows/)).toBeInTheDocument();
    expect(screen.getByText('Working')).toBeInTheDocument();
    expect(screen.getByText('⛔ Turned off after a day of failures')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /Settings/ }).at(-1)!);
    expect(await screen.findByRole('heading', { name: /Send/ })).toBeInTheDocument();
    expect(location.hash).toBe(`#/t/${id}/edit?fold=webhook`);
  });

  it('shows none in the account settings', async () => {
    const m = await loadApp('#/settings');
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Account and sync/ }));
    expect(await screen.findByText('None yet.')).toBeInTheDocument();
  });
});

describe('forge accounts', () => {
  type Link = Record<string, unknown> & { id: string; tracker_id: string; account_id: string; syncing: boolean };
  type Acc = {
    id: string;
    kind: string;
    base_url: string;
    login: string;
    emails: string[];
    name: string | null;
    icon: string | null;
    created_at: string;
  };
  let accs: Acc[];
  let links: Link[];
  let sent: { method: string; path: string; body: Record<string, unknown> }[];
  const fj: Acc = {
    id: 'a0',
    kind: 'forgejo',
    base_url: 'https://git.example.org',
    login: 'alex',
    emails: ['alex@example.org', 'alex@work.example'],
    name: null,
    icon: null,
    created_at: '2026-12-01T06:00:00Z',
  };
  const gh: Acc = {
    id: 'a1',
    kind: 'github',
    base_url: 'https://github.com',
    login: 'alex',
    emails: ['alex@example.org'],
    name: null,
    icon: null,
    created_at: '2026-12-01T06:00:00Z',
  };
  const link = (over: Partial<Link> & { id: string; tracker_id: string; account_id: string }): Link => {
    const a = [fj, gh].find((x) => x.id === over.account_id)!;
    return {
      kind: a.kind,
      base_url: a.base_url,
      login: a.login,
      name: null,
      icon: null,
      emails: ['alex@example.org'],
      since: '2026-01-01T00:00:00Z',
      created_at: '2026-12-01T06:00:00Z',
      last_sync_at: null,
      last_error: null,
      stats: null,
      syncing: false,
      ...over,
    };
  };

  beforeEach(() => {
    accs = [];
    links = [];
    sent = [];
    server.handlers.push(({ url, method, body }) => {
      const p = url.pathname;
      if (!p.startsWith('/api/v1/forge')) return;
      if (method !== 'GET') sent.push({ method, path: p, body: (body ?? {}) as Record<string, unknown> });
      if (p === '/api/v1/forge-accounts' && method === 'GET') return json({ accounts: accs });
      if (p === '/api/v1/forge-accounts') {
        const b = body as { token: string; kind: string };
        if (b.token === 'bad') return json({ error: 'jeton refusé' }, 400);
        const a = b.kind === 'github' ? gh : fj;
        accs = [...accs.filter((x) => x.id !== a.id), a];
        return json({ account: a, repos: 4 }, 201);
      }
      if (p.startsWith('/api/v1/forge-accounts/') && method === 'PATCH') {
        const id = p.split('/')[4];
        const b = body as { name: string | null; icon: string | null };
        accs = accs.map((a) => (a.id === id ? { ...a, name: b.name, icon: b.icon } : a));
        links = links.map((l) => (l.account_id === id ? { ...l, name: b.name, icon: b.icon } : l));
        return json({ account: accs.find((a) => a.id === id) });
      }
      if (p.startsWith('/api/v1/forge-accounts/') && method === 'DELETE') {
        const id = p.split('/')[4];
        accs = accs.filter((a) => a.id !== id);
        links = links.filter((l) => l.account_id !== id);
        return json(null, 204);
      }
      if (p === '/api/v1/forges' && method === 'GET') {
        const out = links;
        // A reading ends by the next look.
        links = links.map((a) =>
          a.syncing
            ? { ...a, syncing: false, last_sync_at: new Date().toISOString(), stats: { repos: 3, mine: 12, added: 12 } }
            : a,
        );
        return json({ forges: out });
      }
      if (p === '/api/v1/forges' && method === 'POST') {
        const b = body as Link;
        const l = link({
          id: `f${links.length}`,
          tracker_id: b.tracker_id,
          account_id: b.account_id,
          emails: b.emails as string[],
          syncing: true,
        });
        links = [...links, l];
        return json({ forge: l }, 201);
      }
      const id = p.split('/')[4];
      if (p.endsWith('/sync') || p.endsWith('/reimport')) {
        links = links.map((a) => (a.id === id ? { ...a, syncing: true } : a));
        return json({ forge: links.find((a) => a.id === id) }, 202);
      }
      if (method === 'PATCH') {
        links = links.map((a) => (a.id === id ? { ...a, ...(body as object) } : a));
        return json({ forge: links.find((a) => a.id === id) });
      }
      if (method === 'DELETE') {
        links = links.filter((a) => a.id !== id);
        return json(null, 204);
      }
    });
  });

  const forge = () => within(document.querySelector('.forges') as HTMLElement);

  async function openForges(arrange: (id: string) => void = () => {}) {
    let id = '';
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker({ ...base, name: 'Commits' }, []).id;
      arrange(id);
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit?fold=forges`);
    await screen.findByText(/Each commit you make becomes an entry/);
    return { ...m, id };
  }

  it('adds a first account from the tracker, picks addresses and a start, and links it', async () => {
    const user = userEvent.setup();
    const m = await openForges();
    expect(await forge().findByRole('link', { name: /Create a token on github.com/ })).toHaveAttribute(
      'href',
      expect.stringContaining('personal-access-tokens'),
    );
    expect(forge().getByText(/can feed other trackers too/)).toBeInTheDocument();
    await user.click(forge().getByRole('button', { name: /GitLab/ }));
    expect(forge().getByRole('textbox', { name: 'Instance address' })).toHaveValue('https://gitlab.com');
    await user.click(forge().getByRole('button', { name: /Forgejo/ }));
    const add = forge().getByRole('button', { name: 'Add the account' });
    expect(add).toBeDisabled();
    await user.type(forge().getByRole('textbox', { name: 'Instance address' }), 'git.example.org');
    await user.type(forge().getByLabelText('Access token (read-only)'), 'bad');
    await user.click(add);
    expect(await forge().findByRole('alert')).toHaveTextContent('jeton refusé');

    await user.clear(forge().getByLabelText('Access token (read-only)'));
    await user.type(forge().getByLabelText('Access token (read-only)'), 'fj-token');
    await user.click(forge().getByRole('button', { name: 'Add the account' }));
    expect(
      await screen.findByText('Account git.example.org · alex added: 4 repositories in sight'),
    ).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({
      method: 'POST',
      path: '/api/v1/forge-accounts',
      body: { kind: 'forgejo', url: 'https://git.example.org', token: 'fj-token' },
    });
    // The only account is picked.
    expect(forge().getByRole('button', { name: /git.example.org · alex/, pressed: true })).toBeInTheDocument();
    await user.click(forge().getByRole('checkbox', { name: 'alex@work.example' }));
    await user.type(forge().getByRole('textbox', { name: 'Add an address' }), 'Alex@Old.example{Enter}');
    await user.click(forge().getByRole('button', { name: 'All' }));
    await user.click(forge().getByRole('button', { name: 'Link the account' }));
    expect(
      await screen.findByText('Account git.example.org · alex linked: first reading under way'),
    ).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({
      method: 'POST',
      path: '/api/v1/forges',
      body: { tracker_id: m.id, account_id: 'a0', emails: ['alex@example.org', 'alex@old.example'], since: null },
    });
    expect(
      await screen.findByText(/3 repositories read, 12 commits of yours, 12 added/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(fold('External data')).toHaveTextContent('commits: git.example.org · alex');
  });

  it('picks an account set elsewhere, or adds another one', async () => {
    const user = userEvent.setup();
    accs = [fj, gh];
    await openForges();
    await user.click(await forge().findByRole('button', { name: /GitHub · alex/ }));
    expect(forge().getByRole('checkbox', { name: 'alex@example.org' })).toBeChecked();
    await user.click(forge().getByRole('button', { name: '＋ New account' }));
    expect(forge().getByText(/joins Settings → Account → External accounts/)).toBeInTheDocument();
    await user.click(forge().getByRole('button', { name: 'Cancel' }));
    await user.click(forge().getByRole('button', { name: 'Since…' }));
    await user.click(forge().getByRole('button', { name: 'Link the account' }));
    await waitFor(() =>
      expect(sent.at(-1)?.body).toMatchObject({
        account_id: 'a1',
        since: new Date(new Date().getFullYear(), 0, 1).toISOString(),
      }),
    );
  });

  it('reads again, changes the addresses and unlinks an account', async () => {
    const user = userEvent.setup();
    accs = [gh];
    await openForges(
      (id) =>
        (links = [
          link({
            id: 'f0',
            tracker_id: id,
            account_id: 'a1',
            last_sync_at: '2026-12-01T05:00:00Z',
            stats: { repos: 2, mine: 5, added: 1 },
          }),
        ]),
    );
    expect(await screen.findByText('GitHub · alex')).toBeInTheDocument();
    expect(screen.getByText(/Commits since/)).toBeInTheDocument();
    expect(screen.getByText(/2 repositories read, 5 commits of yours, 1 added/)).toBeInTheDocument();

    await user.click(forge().getByRole('button', { name: '🔄 Read now' }));
    await waitFor(() => expect(sent.at(-1)?.path).toBe('/api/v1/forges/f0/sync'));

    await user.click(forge().getByRole('button', { name: /Addresses/ }));
    const area = forge().getByRole('textbox', { name: 'Addresses of your commits' });
    await user.clear(area);
    await user.type(area, 'a@b.org, c@d.org');
    await user.click(forge().getByRole('button', { name: 'Save the addresses' }));
    await waitFor(() =>
      expect(sent.at(-1)).toEqual({
        method: 'PATCH',
        path: '/api/v1/forges/f0',
        body: { emails: ['a@b.org', 'c@d.org'] },
      }),
    );

    await user.click(forge().getByRole('button', { name: 'Unlink' }));
    expect(await screen.findByText('Account unlinked')).toBeInTheDocument();
    // The account stays, ready to be linked again.
    expect(await forge().findByRole('button', { name: 'Link the account' })).toBeInTheDocument();
  });

  it('names a forge account, gives it an icon, and reimports it', async () => {
    const user = userEvent.setup();
    accs = [gh];
    await openForges(
      (id) =>
        (links = [
          link({
            id: 'f0',
            tracker_id: id,
            account_id: 'a1',
            last_sync_at: '2026-12-01T05:00:00Z',
            stats: { repos: 2, mine: 5, added: 1, erased: 3 },
          }),
        ]),
    );
    expect(await screen.findByText('GitHub · alex')).toBeInTheDocument();
    // The commits the user erased for good are not forgotten silently.
    expect(forge().getByText(/3 commits erased for good, which the server remembers/)).toBeInTheDocument();

    await user.click(forge().getByRole('button', { name: /Name and icon/ }));
    expect(forge().getByRole('textbox', { name: 'Name' })).toHaveAttribute('placeholder', 'GitHub · alex');
    await user.type(forge().getByRole('textbox', { name: 'Name' }), 'Perso');
    await user.type(forge().getByRole('textbox', { name: 'Icon' }), '🎸');
    await user.click(forge().getByRole('button', { name: 'Save' }));
    // The look is a synced row of the app, not a call to the account's route.
    expect(sent.some((r) => r.method === 'PATCH' && r.path.startsWith('/api/v1/forge-accounts'))).toBe(false);
    expect(await screen.findByText('Source updated')).toBeInTheDocument();
    expect(await forge().findByText('Perso')).toBeInTheDocument();

    // Reimporting asks first.
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await user.click(forge().getByRole('button', { name: /Purge and reimport/ }));
    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining('The server also forgets the commits you erased for good'),
    );
    expect(sent.some((r) => r.path.endsWith('/reimport'))).toBe(false);
    vi.stubGlobal('confirm', () => true);
    await user.click(forge().getByRole('button', { name: /Purge and reimport/ }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'POST', path: '/api/v1/forges/f0/reimport', body: {} }));
    expect(await screen.findByText('Reimporting Perso')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('shows the name and icon of the source in the journal and the entry', async () => {
    const user = userEvent.setup();
    let id = '';
    accs = [{ ...fj, name: 'Maison', icon: '🏡' }];
    const note = 'alex/app : feat: one';
    const source = JSON.stringify({
      forge: 'a0',
      kind: 'forgejo',
      host: 'git.example.org',
      login: 'alex',
      repo: 'alex/app',
      sha: 'abcdef1234567',
      url: null,
      note,
    });
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker({ ...base, name: 'Commits' }, []).id;
      server.seed({
        event: [
          {
            id: '0190a0c0-0000-8000-8000-000000000002',
            tracker_id: id,
            occurred_at: '2026-11-30T09:00:00.000Z',
            tz_offset: 60,
            measures: null,
            note,
            ended_at: null,
            source,
            created_at: '2026-12-01T06:00:00.000Z',
            updated_at: '1895600000000-0000-server',
            deleted_at: null,
            device_id: 'server',
          },
        ],
      });
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}`);
    const badge = await screen.findByTitle('Maison', {}, { timeout: 5000 });
    expect(badge).toHaveTextContent('🏡');
    await user.click(badge.closest('button')!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Maison')).toBeInTheDocument();
    expect(within(dialog).getByText(/🏡/)).toBeInTheDocument();
  });

  it('shows a reading error, and offers another account', async () => {
    const user = userEvent.setup();
    accs = [fj];
    await openForges(
      (id) =>
        (links = [
          link({
            id: 'f0',
            tracker_id: id,
            account_id: 'a0',
            since: null,
            last_sync_at: '2026-12-01T05:00:00Z',
            last_error: 'jeton refusé : vérifie-le',
          }),
        ]),
    );
    expect(await screen.findByText('jeton refusé : vérifie-le')).toBeInTheDocument();
    expect(screen.getByText(/All the history/)).toBeInTheDocument();
    await user.click(forge().getByRole('button', { name: '＋ Link another account' }));
    expect(forge().getByRole('button', { name: 'Add the account' })).toBeInTheDocument();
  });

  it('shows a commit entry with a link to the commit', async () => {
    const user = userEvent.setup();
    let id = '';
    const note = 'alex/app : feat: one';
    const source = JSON.stringify({
      forge: 'f0',
      repo: 'alex/app',
      sha: 'abcdef1234567',
      url: 'https://git.example.org/alex/app/commit/abcdef1',
      note,
    });
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker({ ...base, name: 'Commits' }, []).id;
      server.seed({
        event: [
          {
            id: '0190a0c0-0000-8000-8000-000000000001',
            tracker_id: id,
            occurred_at: '2026-11-30T09:00:00.000Z',
            tz_offset: 60,
            measures: null,
            note,
            ended_at: null,
            source,
            created_at: '2026-12-01T06:00:00.000Z',
            updated_at: '1895600000000-0000-server',
            deleted_at: null,
            device_id: 'server',
          },
        ],
      });
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}`);
    const badge = await screen.findByTitle('Forge', {}, { timeout: 5000 });
    await user.click(badge.closest('button')!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Commit abcdef1 in alex\/app/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'See the commit' })).toHaveAttribute(
      'href',
      'https://git.example.org/alex/app/commit/abcdef1',
    );
  });

  it('ticks the commits stream of a forge account: the counter is made and fed, unticking stops it', async () => {
    const user = userEvent.setup();
    accs = [fj];
    const m = await loadApp('#/settings', () => {});
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    const row = (await screen.findByText('git.example.org · alex')).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Source settings' }));
    await user.click(within(row).getByRole('checkbox', { name: /Commits/ }));
    await waitFor(() => expect(sent.some((r) => r.method === 'POST' && r.path === '/api/v1/forges')).toBe(true));
    const post = sent.find((r) => r.method === 'POST' && r.path === '/api/v1/forges')!;
    expect(post.body).toMatchObject({ account_id: 'a0' });
    const made = m.app.trackers.find((x) => x.name === 'Commits');
    expect(made?.manual).toBe(0);
    expect(post.body.tracker_id).toBe(made?.id);
    await waitFor(() => expect(within(row).getByRole('checkbox', { name: /Commits/ })).toBeChecked());
    vi.stubGlobal('confirm', () => true);
    await user.click(within(row).getByRole('checkbox', { name: /Commits/ }));
    await waitFor(() => expect(sent.some((r) => r.method === 'DELETE' && r.path === '/api/v1/forges/f0')).toBe(true));
  });

  it('lists the external accounts in the settings, with the trackers they feed', async () => {
    const user = userEvent.setup();
    let id = '';
    accs = [fj, gh];
    const m = await loadApp('#/settings', (api) => {
      id = api.saveTracker({ ...base, name: 'Commits' }, []).id;
      links = [link({ id: 'f0', tracker_id: id, account_id: 'a0', last_error: 'limite atteinte' })];
    });
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    expect(await screen.findByText('git.example.org · alex')).toBeInTheDocument();
    expect(screen.getByText('Feeds no tracker yet')).toBeInTheDocument();
    expect(screen.getByText(/limite atteinte/)).toBeInTheDocument();

    // Remove an account: its trackers are named first.
    const confirmSpy = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmSpy);
    const row = screen.getByText('git.example.org · alex').closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Source settings' }));
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('Commits'));
    vi.stubGlobal('confirm', () => true);
    const ghRow = screen.getByText('GitHub · alex').closest('li') as HTMLElement;
    await user.click(within(ghRow).getByRole('button', { name: 'Source settings' }));
    await user.click(within(ghRow).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Account removed')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('GitHub · alex')).not.toBeInTheDocument());

    // Add one from the settings.
    await user.click(screen.getByRole('button', { name: '＋ Add an account' }));
    await user.click(screen.getByRole('button', { name: /^🧑‍💻 GitHub, GitLab, Forgejo/ }));
    await user.type(screen.getByLabelText('Access token (read-only)'), 'gh-token');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    expect(await screen.findByText(/Account GitHub · alex added/)).toBeInTheDocument();

    // Name it from the settings.
    const named = screen.getByText('git.example.org · alex').closest('li') as HTMLElement;
    await user.click(within(named).getByRole('button', { name: /Name and icon/ }));
    await user.type(within(named).getByRole('textbox', { name: 'Name' }), 'Forgejo maison');
    await user.click(within(named).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Forgejo maison')).toBeInTheDocument();
    expect(sent.some((r) => r.method === 'PATCH' && r.path.startsWith('/api/v1/forge-accounts'))).toBe(false);
    const maison = screen.getByText('Forgejo maison').closest('li') as HTMLElement;
    await user.click(within(maison).getByRole('button', { name: 'Source settings' }));
    await user.click(within(maison).getByRole('button', { name: /✏️/ }));
    await waitFor(() => expect(location.hash).toBe(`#/t/${id}/edit?fold=forges`));
  });

  it('shows none in the settings, and closes the form', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings');
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    expect(await screen.findByText('No account yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '＋ Add an account' }));
    await user.click(screen.getByRole('button', { name: /^🧑‍💻 GitHub, GitLab, Forgejo/ }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: '＋ Add an account' })).toBeInTheDocument();
  });
});
