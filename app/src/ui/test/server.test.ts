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

const base: TrackerInput = { name: 'Shows', icon: '🎸', color: null, polarity: 'good', display_mode: 'frequency', goal_kind: null, goal_count: null, goal_period: null };
const passkey = { id: 'p1', kind: 'passkey' as const, provider: 'passkey', label: 'Phone', created_at: '2026-11-01T10:00:00Z', last_used_at: null };
const oidc = { id: 'o1', kind: 'oidc' as const, provider: 'authelia', label: 'alex@example.org', created_at: '2026-11-02T10:00:00Z', last_used_at: null };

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
    expect(screen.getByRole('link', { name: /Sign in with Authelia/ })).toHaveAttribute('href', '/auth/oidc/authelia/start');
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
        tokens = [...tokens, { id: `t${tokens.length}`, name: b.name, scope: b.scope, tracker_id: b.tracker_id, created_at: '2026-11-01T00:00:00Z', last_used_at: tokens.length ? '2026-11-02T00:00:00Z' : null }];
        return json(b.scope === 'webhook' ? { secret: 's3cret', webhook_url: 'https://h/hooks/abc' } : { secret: 's3cret', webhook_url: null });
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/v1/tokens/')) {
        tokens = [];
        return json(null, 204);
      }
    });
    await openAccount((api) => {
      const tr = api.saveTracker({ ...base }, []);
      tokens = [{ id: 'h0', name: 'Shortcut', scope: 'webhook', tracker_id: tr.id, created_at: '2026-11-01T00:00:00Z', last_used_at: null }];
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
    last_sync_at: string | null;
    last_error: string | null;
    stats: { upcoming: number; past: number } | null;
  }
  let feeds: Feed[];
  let linked: unknown[];
  const preview = { name: 'Gigs', total: 3, upcoming: 1, past: 2, first_at: '2025-01-01T20:00:00Z', next: [{ title: 'Big show', location: 'Arena', start: '2027-01-01T20:00:00Z', end: null, all_day: false }, { title: 'Festival', location: null, start: '2027-02-01', end: null, all_day: true }] };

  beforeEach(() => {
    feeds = [];
    linked = [];
    server.handlers.push(({ url, method, body }) => {
      const p = url.pathname;
      if (p === '/api/v1/calendars' && method === 'GET') return json({ calendars: feeds });
      if (p === '/api/v1/calendars/preview') return json(preview);
      if (p === '/api/v1/calendars/account') return json({ calendars: (body as { username: string }).username === 'one' ? [{ url: 'https://dav/1', name: 'Only', color: null }] : [{ url: 'https://dav/1', name: 'Home', color: '#f00' }, { url: 'https://dav/2', name: 'Work', color: null }] });
      if (p === '/api/v1/calendars' && method === 'POST') {
        const b = body as { tracker_id: string; name: string; source: { kind: 'link' | 'caldav' } };
        linked.push(b);
        feeds.push({ id: `f${feeds.length}`, tracker_id: b.tracker_id, kind: b.source.kind, name: b.name, hint: 'hint', last_sync_at: null, last_error: null, stats: null });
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
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Linked calendar/ }));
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
    expect(linked).toEqual([expect.objectContaining({ tracker_id: m.id, name: 'Gigs', source: { kind: 'link', url: 'webcal://p01.icloud.com/x' }, include_past: true, title_filter: null })]);
    expect(screen.getByText('Not read yet')).toBeInTheDocument();
    expect(fold('Linked calendar')).toHaveTextContent('Gigs');

    await user.click(screen.getByRole('button', { name: '🔄 Sync now' }));
    expect(await screen.findByText(/1 upcoming, 2 past/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '＋ Add a source' }));
    await user.click(screen.getByRole('button', { name: 'Unlink' }));
    expect(await screen.findByText('Calendar unlinked')).toBeInTheDocument();
  });

  it('links a CalDAV calendar picked from the account', async () => {
    const user = userEvent.setup();
    await openCalendar();
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    await user.click(screen.getByRole('button', { name: /^Other/ }));
    await user.type(screen.getByRole('textbox', { name: 'CalDAV server address' }), 'https://cloud.example.org/dav');
    await user.click(screen.getByRole('button', { name: 'iCloud' }));
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'me@icloud.com');
    await user.type(screen.getByLabelText('App-specific password'), 'abcd-efgh');
    await user.click(screen.getByRole('button', { name: 'Show my calendars' }));
    await user.click(await screen.findByRole('button', { name: 'Work' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Also import past events/ }));
    await user.click(screen.getByRole('button', { name: 'Link the calendar' }));
    await waitFor(() => expect(linked).toHaveLength(1));
    expect(linked[0]).toMatchObject({ name: 'Work', include_past: false, source: { kind: 'caldav', server: 'https://caldav.icloud.com/', username: 'me@icloud.com', password: 'abcd-efgh', calendar: 'https://dav/2', name: 'Work' } });
  });

  it('picks the only calendar of an account by itself', async () => {
    const user = userEvent.setup();
    await openCalendar();
    await user.click(screen.getByRole('button', { name: '🔒 Account (CalDAV)' }));
    await user.type(screen.getByRole('textbox', { name: 'Apple Account' }), 'one');
    await user.type(screen.getByLabelText('App-specific password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Show my calendars' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
  });

  it('links a checked calendar when the form is saved', async () => {
    const user = userEvent.setup();
    const m = await openCalendar();
    await user.type(screen.getByRole('textbox', { name: 'Calendar address' }), 'https://example.org/cal.ics');
    await user.type(screen.getByRole('textbox', { name: 'Only if the title contains…' }), 'show');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(linked).toHaveLength(1));
    expect(linked[0]).toMatchObject({ name: 'example.org', title_filter: 'show' });
    await waitFor(() => expect(m.router.route.name).toBe('dashboard'));
  });

  it('keeps the form open when linking fails', async () => {
    const user = userEvent.setup();
    server.handlers.unshift(({ url, method }) => (url.pathname === '/api/v1/calendars' && method === 'POST' ? json({ error: 'calendar unreachable' }, 502) : undefined));
    const m = await openCalendar();
    await user.type(screen.getByRole('textbox', { name: 'Calendar address' }), 'https://example.org/cal.ics');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('calendar unreachable');
    expect(m.router.route.name).toBe('edit');
  });

  it('shows a feed error', async () => {
    feeds = [{ id: 'f0', tracker_id: '', kind: 'caldav', name: 'Home', hint: 'me@icloud.com', last_sync_at: '2026-11-28T10:00:00Z', last_error: 'Wrong password', stats: { upcoming: 0, past: 4 } }];
    let id = '';
    const m = await loadApp('#/', (api) => void (id = api.saveTracker({ ...base }, []).id));
    feeds[0].tracker_id = id;
    await waitFor(() => expect(m.sync.user).not.toBeNull());
    goTo(`#/t/${id}/edit`);
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Linked calendar/ }));
    expect(screen.getByText('Wrong password')).toBeInTheDocument();
    expect(screen.getByText(/Read/)).toBeInTheDocument();
    within(document.body);
  });
});

describe('tracker webhooks', () => {
  interface Hook { id: string; name: string; scope: string; tracker_id: string | null; last_used_at: string | null }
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

    await user.click(within(screen.getByText('NFC tag', { selector: 'strong' }).closest('li')!).getByRole('button', { name: 'Revoke' }));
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
    await openHooks({ ...base }, (id) => [{ id: 'h0', name: 'NFC tag', scope: 'webhook', tracker_id: id, last_used_at: null }]);
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('NFC tag', { selector: 'strong' })).toBeInTheDocument();
    server.handlers.unshift(({ url, method }) => (url.pathname === '/api/v1/tokens' && method === 'POST' ? json({ error: 'Too many webhooks' }, 400) : undefined));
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
