import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import type { TileInput } from '../../lib/types';

const base: TileInput = {
  name: 'Water',
  icon: '💧',
  color: null,
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

let server: FakeServer;
let downloads: { name: string; blob: Blob }[];

beforeEach(() => {
  server = new FakeServer();
  server.health = null;
  server.install();
  vi.stubGlobal('confirm', () => true);
  downloads = [];
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, blob: new Blob() });
  });
});

const fold = (title: string) => screen.getByRole('button', { name: new RegExp(`^${title}`) });

describe('settings', () => {
  it('switches the language', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Language/ }));
    await user.click(screen.getByRole('button', { name: 'Français' }));
    expect(await screen.findByRole('heading', { name: 'Réglages' })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('fr');
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });

  it('exports the data in each format', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings', (api) => void api.saveTile({ ...base }, []));
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    expect(screen.getByText(/stored only in this browser/)).toBeInTheDocument();
    for (const name of ['SQLite file', 'JSON', 'CSV (spreadsheet)']) {
      await user.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    }
    expect(downloads.map((d) => d.name.replace(/\d{4}-\d\d-\d\d/, 'DATE'))).toEqual([
      'lifelog-DATE.lifelog.sqlite',
      'lifelog-DATE.json',
      'lifelog-DATE.csv',
    ]);
  });

  it('reports an export error', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    vi.spyOn(m.db, 'call').mockRejectedValueOnce(new Error('no space'));
    await user.click(screen.getByRole('button', { name: 'JSON' }));
    expect(await screen.findByText('no space')).toBeInTheDocument();
  });

  it('imports a JSON export, and says when a file is not one', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings');
    const json = await (async () => {
      const { createApi } = await import('../../lib/db/api');
      const { memorySql, sqlite3 } = await import('../../test/sqlite');
      const other = createApi(await sqlite3(), await memorySql(), true);
      other.saveTile({ ...base, name: 'Imported' }, []);
      return JSON.stringify(other.exportJson());
    })();
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    await user.upload(input, new File([json], 'export.json'));
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['Imported']));
    expect(await screen.findByText(/Import done: 1 added/)).toBeInTheDocument();

    await user.upload(input, new File(['nope'], 'x.txt'));
    expect(await screen.findByText(/Unrecognized file/)).toBeInTheDocument();
  });

  it('has one import for everything, and no separate Apple Health section', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    expect(screen.queryByRole('button', { name: /^Apple Health/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    expect(screen.getByLabelText('Import a file')).toBeInTheDocument();
    expect(screen.getByText(/LifeLog backup/)).toBeInTheDocument();
    expect(screen.getAllByText(/Apple Health/).length).toBeGreaterThan(0);
  });

  it('lists what the file imports brought, with the date of the last one', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings', (api) => {
      const t = api.saveTile({ ...base }, []);
      api.importFrom('health', t.id, [
        {
          id: 'e1',
          key: 'bp',
          uid: 'u1',
          start: '2026-12-02T07:00:00.000Z',
          end: null,
          tz_offset: 60,
          measures: null,
          note: null,
          hash: 'h',
        },
      ]);
    });
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    await user.click(await screen.findByRole('button', { name: /^External accounts/ }));
    expect(await screen.findByRole('heading', { name: 'Imported' })).toBeInTheDocument();
    expect(await screen.findByText(/Last import: .* · 1 events/)).toBeInTheDocument();
    // The tiles a source feeds are on its line.
    expect(screen.getByRole('button', { name: 'Water' })).toBeInTheDocument();
    expect(screen.getAllByText('Never imported')).toHaveLength(2);
  });

  it('changes the name and icon of an imported source', async () => {
    const user = userEvent.setup();
    localStorage.clear();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    await user.click(await screen.findByRole('button', { name: /^External accounts/ }));
    const row = (await screen.findByText('Strava')).closest('li')!;
    await user.click(within(row).getByRole('button', { name: /Change|Edit|Name/i }));
    const name = within(row).getByPlaceholderText('Strava');
    await user.type(name, 'Sorties');
    await user.click(within(row).getByRole('button', { name: /Save|OK/i }));
    expect(await screen.findByText('Sorties')).toBeInTheDocument();
  });

  it('opens the accounts when a tile sends here with ?fold=accounts', async () => {
    await loadApp('#/settings?fold=accounts');
    expect(await screen.findByRole('heading', { name: 'Imported' })).toBeInTheDocument();
  });

  it('offers the demo data in the import zone, next to the other imports', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings', (api) => void api.saveTile({ ...base }, []));
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    await user.click(screen.getByRole('button', { name: /Try with demo data/ }));
    expect(await screen.findByText('Demo data loaded')).toBeInTheDocument();
    await waitFor(() => expect(m.app.tiles.length).toBeGreaterThan(1));
    expect(m.app.tiles.some((tr) => tr.name.endsWith('(demo)'))).toBe(true);
    expect(m.app.tiles.some((tr) => tr.name === 'Water')).toBe(true);
  });

  it('tells which tiles of an import stay in the trash', async () => {
    const user = userEvent.setup();
    let json = '';
    const m = await loadApp('#/settings', (api) => {
      const t = api.saveTile({ ...base, name: 'Old' }, []);
      json = JSON.stringify(api.exportJson());
      api.deleteTile(t.id);
    });
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File([json], 'export.json'));
    expect(await screen.findByText(/1 tile\(s\) from the file were deleted since/)).toBeInTheDocument();
    expect(m.app.deleted).toHaveLength(1);
  });

  it('offers to restore what a file brings back from the erased, and imports it once chosen', async () => {
    const user = userEvent.setup();
    let json = '';
    const m = await loadApp('#/settings', (api) => {
      const a = api.saveTile({ ...base, name: 'Wine' }, []);
      api.saveEvent({ tile_id: a.id });
      api.saveEvent({ tile_id: a.id });
      const b = api.saveTile({ ...base, name: 'Tea' }, []);
      api.saveEvent({ tile_id: b.id });
      json = JSON.stringify(api.exportJson());
      for (const t of [a, b]) {
        api.deleteTile(t.id);
        api.purgeTile(t.id);
      }
    });
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File([json], 'export.json'));
    expect(await screen.findByText('Items erased for good')).toBeInTheDocument();
    expect(screen.getByText('2 event(s)')).toBeInTheDocument();
    expect(m.app.tiles).toHaveLength(0);

    // Keep Tea erased, restore Wine.
    await user.click(screen.getByRole('checkbox', { name: /Tea/ }));
    await user.click(screen.getByRole('button', { name: 'Restore and import' }));
    expect(await screen.findByText(/Import done: 3 added/)).toBeInTheDocument();
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['Wine']));
    expect(screen.queryByText('Items erased for good')).toBeNull();
  });

  it('keeps the items erased when the person declines', async () => {
    const user = userEvent.setup();
    let json = '';
    const m = await loadApp('#/settings', (api) => {
      const a = api.saveTile({ ...base, name: 'Wine' }, []);
      json = JSON.stringify(api.exportJson());
      api.deleteTile(a.id);
      api.purgeTile(a.id);
    });
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File([json], 'export.json'));
    await user.click(await screen.findByRole('button', { name: 'Keep them erased' }));
    expect(screen.queryByText('Items erased for good')).toBeNull();
    expect(m.app.tiles).toHaveLength(0);
  });

  it('restores archived tiles and empties the trash', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings', (api) => {
      const a = api.saveTile({ ...base, name: 'Archived' }, []);
      api.setArchived(a.id, true);
      const d = api.saveTile({ ...base, name: 'Deleted' }, []);
      api.saveEvent({ tile_id: d.id });
      api.deleteTile(d.id);
      const d2 = api.saveTile({ ...base, name: 'Purged' }, []);
      api.deleteTile(d2.id);
      const k = api.saveTile({ ...base, name: 'Kept' }, []);
      const e1 = api.saveEvent({ tile_id: k.id });
      const e2 = api.saveEvent({ tile_id: k.id });
      api.deleteEvent(e1.id);
      api.deleteEvent(e2.id);
    });
    await user.click(await screen.findByRole('button', { name: /^Archived tiles/ }));
    await user.click(screen.getByRole('button', { name: 'Unarchive' }));
    await waitFor(() => expect(m.app.archived).toHaveLength(0));

    await user.click(screen.getByRole('button', { name: /^Trash/ }));
    const row = (text: string | RegExp) => screen.getByText(text).closest('li')!;
    await user.click(within(row('💧 Deleted')).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('“Deleted” restored')).toBeInTheDocument();
    await user.click(within(row('💧 Purged')).getByRole('button', { name: 'Delete for good' }));
    expect(await screen.findByText('“Purged” deleted for good')).toBeInTheDocument();
    await waitFor(() => expect(m.app.deleted).toHaveLength(0));
    const events = () => screen.getAllByText(/💧 Kept ·/).map((el) => el.closest('li')!);
    await user.click(within(events()[0]).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Event restored')).toBeInTheDocument();
    await user.click(within(events()[0]).getByRole('button', { name: 'Delete for good' }));
    expect(await screen.findByText('Event erased for good')).toBeInTheDocument();
    await waitFor(() => expect(m.app.deletedEvents).toHaveLength(0));
  });

  it('keeps the trash when the purge is not confirmed', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('confirm', () => false);
    const m = await loadApp('#/settings', (api) => {
      const t = api.saveTile({ ...base }, []);
      const e = api.saveEvent({ tile_id: t.id });
      api.deleteEvent(e.id);
      api.deleteTile(api.saveTile({ ...base, name: 'Gone' }, []).id);
    });
    await user.click(await screen.findByRole('button', { name: /^Trash/ }));
    for (const b of screen.getAllByRole('button', { name: 'Delete for good' })) await user.click(b);
    expect(m.app.deleted).toHaveLength(1);
    expect(m.app.deletedEvents).toHaveLength(1);
  });

  it('opens an archived tile', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings', (api) =>
      api.setArchived(api.saveTile({ ...base, name: 'Old' }, []).id, true),
    );
    await user.click(await screen.findByRole('button', { name: /^Archived tiles/ }));
    await user.click(screen.getByRole('button', { name: '💧 Old' }));
    await waitFor(() => expect(m.router.route.name).toBe('tile'));
    expect(await screen.findByRole('heading', { name: '💧 Old' })).toBeInTheDocument();
  });

  it('warns about data kept in memory only', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings', {
      storage: { persistent: false, problem: { issue: 'unsupported', detail: 'no OPFS' } },
    });
    expect(await screen.findByRole('button', { name: /^Data/ })).toHaveTextContent('Data not saved');
    await user.click(fold('Data'));
    expect(screen.getByText(/cannot save data on this device/)).toBeInTheDocument();
    expect(screen.getByText('no OPFS')).toBeInTheDocument();
  });

  it('tells when the browser may clear the data', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { storage: { persisted: async () => false } }));
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    expect(await screen.findByText(/may clear it when space runs low/)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('shows the solo mode and the about section', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Account and sync/ }));
    expect(screen.getByText(/Solo mode: no server/)).toBeInTheDocument();
    await user.click(fold('About'));
    expect(screen.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', 'https://github.com/Djabx/lifelog');
  });
});
