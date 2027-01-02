/** The screens of a connector described by its manifest alone (Steam): the links of a tile, the accounts, adding one. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import ConnectorLinks from '../components/ConnectorLinks.svelte';
import ConnectorAccounts from '../components/ConnectorAccounts.svelte';
import ExternalAccounts from '../components/ExternalAccounts.svelte';
import { sync } from '../../lib/sync/sync.svelte';
import { app, toasts } from '../../lib/state.svelte';
import type { Tile } from '../../lib/types';
import { FakeServer, json } from '../../test/server';
import { rawApi, resetDb } from '../../test/db';

let server: FakeServer;
let sent: { method: string; path: string; body: unknown }[];

const link = (over: object = {}) => ({
  id: 'l1',
  tile_id: 't1',
  account_id: 'a1',
  connector: 'steam',
  settings: { what: 'achievements' },
  created_at: '2026-12-11T10:00:00.000Z',
  ...over,
});
let accounts: object[];

beforeEach(async () => {
  await resetDb();
  server = new FakeServer();
  server.install();
  sent = [];
  sync.mode = 'server';
  sync.user = { id: 'u1', display_name: 'Alex' };
  accounts = [
    { id: 'a1', connector: 'steam', name: 'Gabe', last_sync_at: null, last_error: null, stored: ['key'], links: [] },
  ];
  server.handlers.push(({ url, method, body }) => {
    if (!url.pathname.startsWith('/api/v1/connectors/steam/')) return undefined;
    if (method === 'GET' && url.pathname.endsWith('/accounts')) return json({ accounts });
    sent.push({ method, path: url.pathname, body });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (url.pathname.endsWith('/sync')) return json({ account: accounts[0] }, 202);
    return json(url.pathname.endsWith('/accounts') ? { account: accounts[0] } : { link: link() }, 201);
  });
});

afterEach(() => {
  app.tiles = [];
  sync.mode = 'solo';
  sync.user = null;
});

const tile = { id: 't1' } as Tile;

describe('Replacing the secret of an account', () => {
  it('sends only the new key, and keeps the account', async () => {
    const user = userEvent.setup();
    accounts = [{ ...accounts[0], settings: { steamid: '765' }, last_error: '{"code":"steam.bad_key"}' }];
    render(ConnectorAccounts);
    await user.click(await screen.findByRole('button', { name: 'Source settings' }));
    await user.click(screen.getByRole('button', { name: /^🔑 Replace: / }));
    // Nothing else of the account is asked again.
    expect(screen.queryByLabelText(/SteamID/)).toBeNull();
    const save = screen.getByRole('button', { name: 'Replace' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/key/i), ' NEW ');
    await user.click(save);
    await waitFor(() => expect(toasts.list.at(-1)?.text).toMatch(/Gabe/));
    expect(sent).toEqual([{ method: 'PATCH', path: '/api/v1/connectors/steam/accounts/a1', body: { key: 'NEW' } }]);
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
  });

  it('says why a key is refused, and can be cancelled', async () => {
    const user = userEvent.setup();
    server.handlers.unshift(({ method }) =>
      method === 'PATCH'
        ? json({ error: 'no', code: 'accounts.other_account', args: { name: 'Bob' } }, 400)
        : undefined,
    );
    render(ConnectorAccounts);
    await user.click(await screen.findByRole('button', { name: 'Source settings' }));
    await user.click(screen.getByRole('button', { name: /^🔑 Replace: / }));
    await user.type(screen.getByLabelText(/key/i), 'BOB');
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('another account (Bob)');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('ConnectorLinks', () => {
  it('asks for an account first when there is none', async () => {
    accounts = [];
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    expect(await screen.findByText('Add a Steam account first, in the settings.')).toBeInTheDocument();
  });

  it('links an account with the settings of the manifest', async () => {
    const user = userEvent.setup();
    const linked = vi.fn();
    render(ConnectorLinks, { props: { connector: 'steam', tile, onlinked: linked } });
    await user.click(await screen.findByRole('button', { name: /Link an account/ }));
    // The stream is picked; the setting it fixes is not asked again.
    expect(screen.queryByRole('button', { name: /Time played/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Steam playtime/ }));
    await user.type(screen.getByLabelText('Only games whose name contains…'), ' portal ');
    await user.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(linked).toHaveBeenCalled());
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/v1/connectors/steam/links',
        body: { account_id: 'a1', tile_id: 't1', settings: { what: 'playtime', title_filter: 'portal' } },
      },
    ]);
  });

  it('reads the history of a Garmin link again after asking, and offers it to no connector that cannot', async () => {
    const user = userEvent.setup();
    const garmin = {
      ...accounts[0],
      connector: 'garmin',
      links: [link({ connector: 'garmin', settings: { what: 'running' } })],
    };
    server.handlers.unshift(({ url, method }) => {
      if (!url.pathname.startsWith('/api/v1/connectors/garmin/')) return undefined;
      if (method === 'GET') return json({ accounts: [garmin] });
      sent.push({ method, path: url.pathname, body: null });
      return json({ account: garmin }, 202);
    });
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    const view = render(ConnectorLinks, { props: { connector: 'garmin', tile } });
    const button = await screen.findByRole('button', { name: /Read the history again/ });
    await user.click(button);
    await waitFor(() => expect(ask).toHaveBeenCalledWith(expect.stringMatching(/get the values they lack/)));
    expect(sent).toEqual([]);
    ask.mockReturnValue(true);
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(sent.map((r) => r.path)).toEqual(['/api/v1/connectors/garmin/links/l1/reimport']));
    view.unmount();

    (accounts[0] as { links: object[] }).links = [link()];
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    await screen.findByRole('button', { name: 'Unlink' });
    expect(screen.queryByRole('button', { name: /history again|reimport/i })).toBeNull();
  });

  it('shows the links of the tile, changes their settings and unlinks them', async () => {
    (accounts[0] as { links: object[] }).links = [
      link({ settings: { what: 'playtime', title_filter: 'portal' } }),
      link({ id: 'l2', tile_id: 'other' }),
    ];
    vi.stubGlobal('confirm', () => true);
    const user = userEvent.setup();
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    // Only this tile's link, worded by the manifest.
    expect(await screen.findByText('Time played · Only games whose name contains… portal')).toBeInTheDocument();
    expect(screen.getAllByText('Gabe')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Settings/ }));
    expect(screen.getByLabelText('Only games whose name contains…')).toHaveValue('portal');
    await user.click(screen.getByRole('button', { name: /Achievements/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'PATCH',
      path: '/api/v1/connectors/steam/links/l1/settings',
      body: { what: 'achievements', title_filter: 'portal' },
    });
    await user.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ method: 'DELETE', path: '/api/v1/connectors/steam/links/l1' });
    vi.unstubAllGlobals();
  });

  it('names the instance of each account that feeds the tile, so two accounts of one forge differ', async () => {
    const forge = (id: string, instance: string) => ({
      id,
      connector: 'forge',
      name: 'GitLab · Djabx',
      settings: { kind: 'gitlab', instance },
      last_sync_at: null,
      last_error: null,
      links: [{ id: `l-${id}`, tile_id: 't1', account_id: id, connector: 'forge', settings: {} }],
    });
    server.handlers.unshift(({ url, method }) =>
      url.pathname === '/api/v1/connectors/forge/accounts' && method === 'GET'
        ? json({ accounts: [forge('f1', 'https://gitlab.com'), forge('f2', 'https://framagit.org')] })
        : undefined,
    );
    render(ConnectorLinks, { props: { connector: 'forge', tile } });
    expect(await screen.findByRole('link', { name: 'gitlab.com' })).toHaveAttribute('href', 'https://gitlab.com');
    expect(screen.getByRole('link', { name: 'framagit.org' })).toBeVisible();
  });

  it('says why it failed instead of pretending there is no account', async () => {
    server.handlers.unshift(({ url, method }) =>
      url.pathname === '/api/v1/connectors/steam/accounts' && method === 'GET'
        ? json({ error: 'boom' }, 500)
        : undefined,
    );
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Add a Steam account first, in the settings.')).toBeNull();
  });

  it('keeps the link when unlinking is not confirmed', async () => {
    (accounts[0] as { links: object[] }).links = [link()];
    vi.stubGlobal('confirm', () => false);
    const user = userEvent.setup();
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    await user.click(await screen.findByRole('button', { name: /Unlink/ }));
    expect(sent).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('says it needs a server in standalone mode', () => {
    sync.mode = 'solo';
    sync.user = null;
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    expect(screen.getByText(/read by the server/)).toBeInTheDocument();
  });
});

describe('Settings: accounts of a connector described by its manifest', () => {
  it('keeps the figures in the diagnostic panel, and shows only what failed on the row', async () => {
    (accounts[0] as Record<string, unknown>).links = [link()];
    (accounts[0] as Record<string, unknown>).last_sync_at = '2026-12-11T10:00:00.000Z';
    (accounts[0] as Record<string, unknown>).stats = { games: 12, links: 1, added: 5, erased: 0 };
    const { unmount } = render(ConnectorAccounts, {});
    await screen.findByText('Steam · Gabe');
    expect(screen.queryByText(/12 games read/)).toBeNull();
    expect(screen.queryByText(/Read /)).toBeNull();
    const diag = screen.getByRole('button', { name: 'Diagnostics' });
    await userEvent.click(diag);
    expect(diag).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText(/12 games read, 1 tile\(s\) linked, 5 events added/)).toBeInTheDocument();
    // a click elsewhere leaves the button pressed while its panel is open
    await userEvent.click(document.body);
    expect(diag).toHaveAttribute('aria-expanded', 'true');
    unmount();
    (accounts[0] as Record<string, unknown>).last_error = JSON.stringify({
      code: 'steam.private',
      args: {},
      text: 'x',
    });
    const { unmount: unmount2 } = render(ConnectorAccounts, {});
    expect((await screen.findAllByText(/Make your Steam profile/)).length).toBeGreaterThan(0);
    unmount2();
    (accounts[0] as Record<string, unknown>).links = [];
    render(ConnectorAccounts, {});
    expect(await screen.findByText(/Make your Steam profile/)).toBeInTheDocument();
    expect(screen.getByText(/feeds no tile/i)).toBeInTheDocument();
  });

  it('names a trashed tile and sends to the trash instead of a missing page', async () => {
    (accounts[0] as Record<string, unknown>).links = [link({ tile_id: 't9' })];
    app.tiles = [];
    app.deleted = [{ id: 't9', name: 'Games', icon: null, event_count: 0 } as Tile & { event_count: number }];
    render(ConnectorAccounts, {});
    const chip = await screen.findByRole('button', { name: /Games \(trash\)/ });
    expect(screen.queryByText('t9')).toBeNull();
    await userEvent.click(chip);
    expect(location.hash).toContain('settings?fold=trash');
    app.deleted = [];
  });

  const ticks = () => screen.getAllByRole('checkbox');
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await screen.findByText('Steam · Gabe');
    await user.click(screen.getByRole('button', { name: 'Source settings' }));
  };

  it('lists the streams of the source, ticked when a tile is fed', async () => {
    (accounts[0] as Record<string, unknown>).links = [link({ tile_id: 't9', settings: { what: 'playtime' } })];
    app.tiles = [{ id: 't9', name: 'Games', icon: '🎮', archived_at: null } as Tile];
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    expect(screen.getByRole('checkbox', { name: /Steam achievements/ })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Steam playtime/ })).toBeChecked();
    expect(screen.getByText(/→ Games/)).toBeInTheDocument();
  });

  it('ticking a stream makes its tile, with the fields it needs, and feeds it', async () => {
    const api = await rawApi();
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    await user.click(screen.getByRole('checkbox', { name: /Steam playtime/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    const [made] = api.listTiles().filter((x) => x.name === 'Steam playtime');
    expect(made.icon).toBe('⏱️');
    expect(api.listFields(made.id).map((f) => [f.name, f.unit])).toEqual([['Time played', 'min']]);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/api/v1/connectors/steam/links',
      body: { account_id: 'a1', tile_id: made.id, settings: { what: 'playtime' } },
    });
  });

  it('makes a tile without fields for achievements', async () => {
    const api = await rawApi();
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    await user.click(ticks()[0]);
    await waitFor(() => expect(sent).toHaveLength(1));
    const [made] = api.listTiles().filter((x) => x.name === 'Steam achievements');
    expect(api.listFields(made.id)).toHaveLength(0);
    expect(sent[0].body).toMatchObject({ settings: { what: 'achievements' } });
  });

  it('says why feeding a tile failed, and a retry feeds the tile already made', async () => {
    const api = await rawApi();
    server.handlers.unshift(({ url, method }) =>
      method === 'POST' && url.pathname.endsWith('/links') ? json({ error: 'nope' }, 400) : undefined,
    );
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await open(user);
    await user.click(ticks()[0]);
    await waitFor(() => expect(toasts.list.some((x) => x.text === 'nope')).toBe(true));
    await user.click(ticks()[0]);
    await waitFor(() => expect(toasts.list.filter((x) => x.text === 'nope')).toHaveLength(2));
    expect(api.listTiles().filter((x) => x.name === 'Steam achievements')).toHaveLength(1);
  });

  it('unticking stops feeding the tile, after a confirmation, and keeps it', async () => {
    (accounts[0] as Record<string, unknown>).links = [link({ tile_id: 't9', settings: { what: 'achievements' } })];
    app.tiles = [{ id: 't9', name: 'Games', icon: null, archived_at: null } as Tile];
    const user = userEvent.setup();
    vi.stubGlobal('confirm', () => false);
    render(ConnectorAccounts, {});
    await open(user);
    await user.click(screen.getByRole('checkbox', { name: /Steam achievements/ }));
    expect(sent).toHaveLength(0);
    // Not confirmed: the tile is still fed, the box says so.
    expect(screen.getByRole('checkbox', { name: /Steam achievements/ })).toBeChecked();
    vi.stubGlobal('confirm', () => true);
    await user.click(screen.getByRole('checkbox', { name: /Steam achievements/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: 'DELETE', path: '/api/v1/connectors/steam/links/l1' });
    expect(app.tiles.map((x) => x.id)).toContain('t9');
  });

  it('lists the accounts, reads one now and removes one', async () => {
    (accounts[0] as { links: object[] }).links = [link()];
    vi.stubGlobal('confirm', () => true);
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    expect(await screen.findByText('Steam · Gabe')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Source settings' }));
    await user.click(screen.getByRole('button', { name: /Read now/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/api/v1/connectors/steam/accounts/a1/sync' });
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ method: 'DELETE', path: '/api/v1/connectors/steam/accounts/a1' });
    vi.unstubAllGlobals();
  });

  it('keeps the account when removing is not confirmed', async () => {
    vi.stubGlobal('confirm', () => false);
    const user = userEvent.setup();
    render(ConnectorAccounts, {});
    await user.click(await screen.findByRole('button', { name: 'Source settings' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(sent).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('adds an account from the picker, with the form of the manifest', async () => {
    accounts = [];
    const user = userEvent.setup();
    render(ExternalAccounts, {});
    await user.click(await screen.findByRole('button', { name: /Add an account/ }));
    await user.click(screen.getByRole('button', { name: /Steam/ }));
    await user.type(screen.getByLabelText('SteamID or profile name'), ' gaben ');
    await user.type(screen.getByLabelText('Steam Web API key'), ' KEY ');
    await user.click(screen.getByRole('button', { name: 'Add the account' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'POST',
      path: '/api/v1/connectors/steam/accounts',
      body: { steamid: 'gaben', key: 'KEY' },
    });
  });
});

describe('ConnectorForm placeholders', () => {
  it('words a placeholder from its i18n key, and keeps a literal one as it is', async () => {
    const user = userEvent.setup();
    render(ConnectorLinks, { props: { connector: 'steam', tile } });
    await user.click(await screen.findByRole('button', { name: /Link an account/ }));
    expect(screen.getByPlaceholderText('Leave empty for every game')).toBeInTheDocument();
  });
});

describe('Settings: a Lichess account with two streams', () => {
  const setup = () => {
    const lichess = {
      id: 'a1',
      connector: 'lichess',
      name: 'magnus',
      last_sync_at: null,
      last_error: null,
      stored: [],
      links: [] as object[],
    };
    const gate: { release: () => void; wait: Promise<void> | null } = { release: () => {}, wait: null };
    server.handlers.unshift(async ({ url, method, body }) => {
      if (!url.pathname.startsWith('/api/v1/connectors/lichess/')) return undefined;
      if (method === 'GET' && url.pathname.endsWith('/accounts')) return json({ accounts: [lichess] });
      sent.push({ method, path: url.pathname, body });
      await gate.wait;
      const b = body as { tile_id: string; settings: object };
      lichess.links.push(
        link({ id: `l${sent.length}`, connector: 'lichess', tile_id: b.tile_id, settings: b.settings }),
      );
      return json({ link: {} }, 201);
    });
    return { lichess, gate };
  };
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(ConnectorAccounts, {});
    await screen.findByText(/magnus/);
    await user.click(screen.getByRole('button', { name: 'Source settings' }));
  };
  const games = () => screen.getByRole('checkbox', { name: /games/i });
  const puzzles = () => screen.getByRole('checkbox', { name: /puzzles/i });

  it('ticks both streams in turn, one link each', async () => {
    setup();
    const api = await rawApi();
    const user = userEvent.setup();
    await open(user);
    await user.click(games());
    await waitFor(() => expect(games()).toBeChecked());
    await user.click(puzzles());
    await waitFor(() => expect(puzzles()).toBeChecked());
    expect(games()).toBeChecked();
    expect(sent.map((x) => (x.body as { settings: object }).settings)).toEqual([
      { what: 'games' },
      { what: 'puzzles' },
    ]);
    expect(api.listTiles().filter((x) => /games/i.test(x.name))).toHaveLength(1);
  });

  it('keeps a stream ticked while it is made, and makes it once, whatever is tapped meanwhile', async () => {
    const { gate } = setup();
    gate.wait = new Promise((r) => (gate.release = r));
    const api = await rawApi();
    const user = userEvent.setup();
    await open(user);
    await user.click(games());
    await waitFor(() => expect(sent).toHaveLength(1));
    // Still being made: the box shows what it is becoming, and cannot be tapped again.
    expect(games()).toBeChecked();
    expect(games()).toBeDisabled();
    await user.click(puzzles());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(games()).toBeChecked();
    expect(puzzles()).toBeChecked();
    await user.click(games());
    expect(sent).toHaveLength(2);
    gate.release();
    await waitFor(() => expect(games()).not.toBeDisabled());
    await waitFor(() => expect(puzzles()).not.toBeDisabled());
    expect(games()).toBeChecked();
    expect(puzzles()).toBeChecked();
    expect(sent).toHaveLength(2);
    expect(api.listTiles().filter((x) => /games/i.test(x.name))).toHaveLength(1);
  });

  it('still lists the account when two links feed the same tile', async () => {
    const { lichess } = setup();
    lichess.links = [
      link({ id: 'l1', connector: 'lichess', tile_id: 't9', settings: { what: 'games' } }),
      link({ id: 'l2', connector: 'lichess', tile_id: 't9', settings: { what: 'games' } }),
    ];
    app.tiles = [{ id: 't9', name: 'Games', icon: null, archived_at: null } as Tile];
    render(ConnectorAccounts, {});
    expect(await screen.findByText(/magnus/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Games/ })).toHaveLength(1);
  });
});
