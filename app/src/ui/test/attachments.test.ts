import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp, goTo } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import { rawApi } from '../../test/db';
import type { Api } from '../../lib/db/api';
import type { TileInput } from '../../lib/types';

const base: TileInput = {
  name: 'Run',
  icon: '🏃',
  color: '#46a758',
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};
const file = (name: string, content: string, type = 'application/octet-stream') => new File([content], name, { type });

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => vi.unstubAllGlobals());

async function openEvent(arrange: (api: Api) => { id: string }) {
  let id = '';
  const m = await loadApp('#/', (api) => void (id = arrange(api).id));
  goTo(`#/t/${id}`);
  await screen.findByRole('button', { name: 'Edit' });
  return { ...m, id };
}

const withRun = (api: Api) => {
  const t = api.saveTile({ ...base }, []);
  api.saveEvent({ tile_id: t.id, note: 'morning run' });
  return t;
};

describe('attachments in the entry dialog', () => {
  it('attaches, downloads and removes a file, and marks the entry in the journal', async () => {
    const user = userEvent.setup();
    const url = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() }));
    const m = await openEvent(withRun);
    await user.click(screen.getByText('morning run').closest('button')!);
    let dialog = await screen.findByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Attach a file'), file('morning.gpx', '<gpx/>'));
    await within(dialog).findByText('morning.gpx');
    expect(within(dialog).getByText(/6 B/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Download morning.gpx' }));
    await waitFor(() => expect(url).toHaveBeenCalled());

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('img', { name: '1 attached file(s)' })).toBeInTheDocument();

    // With a route, the entry opens on its reading page.
    await user.click(screen.getByText('morning run').closest('button')!);
    await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove morning.gpx' }));
    await waitFor(() => expect(within(dialog).queryByText('morning.gpx')).not.toBeInTheDocument());
    expect((await rawApi()).attachmentUsage().used).toBe(0);
    expect(m.app.rev).toBeGreaterThan(0);
  });

  it('says so when a file does not fit', async () => {
    const user = userEvent.setup();
    await openEvent(withRun);
    (await rawApi()).setAttachmentCap(3);
    await user.click(screen.getByText('morning run').closest('button')!);
    const dialog = await screen.findByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Attach a file'), file('big.fit', '123456'));
    expect(await screen.findByText(/Not enough room for attachments/)).toBeInTheDocument();
    expect(within(dialog).queryByText('big.fit')).not.toBeInTheDocument();
  });

  it('says so when a stored file has lost its content', async () => {
    const user = userEvent.setup();
    const { id } = await openEvent(withRun);
    const api = await rawApi();
    const ev = (await api.listEventsPage(0, 10)).events.find((e) => e.tile_id === id)!;
    await api.addAttachment(ev.id, { name: 'lost.gpx', mime: '', bytes: new Uint8Array([1]) });
    vi.spyOn(api, 'readAttachment').mockResolvedValue(null);
    await user.click(screen.getByText('morning run').closest('button')!);
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Download lost.gpx' }));
    expect(await screen.findByText(/no longer on this device/)).toBeInTheDocument();
  });

  it('keeps files picked for a new entry until it is saved', async () => {
    const user = userEvent.setup();
    const m = await openEvent((api) => api.saveTile({ ...base }, []));
    await user.click(screen.getByRole('button', { name: '📅 Plan' }));
    const dialog = await screen.findByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Attach a file'), [
      file('a.gpx', 'x'),
      file('b.txt', 'yy', 'text/plain'),
    ]);
    await within(dialog).findByText('a.gpx');
    expect(within(dialog).getAllByText(/will be attached on save/)).toHaveLength(2);
    await user.click(within(dialog).getByRole('button', { name: 'Remove b.txt' }));
    expect(within(dialog).queryByText('b.txt')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Plan' }));
    await waitFor(async () => expect((await rawApi()).attachmentUsage().used).toBe(1));
    expect(m.app.rev).toBeGreaterThan(0);
  });
});

describe('attachments in settings', () => {
  it('shows the room used and changes the limit', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    const api = await rawApi();
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    expect(await screen.findByText('0 B used of 100 MB')).toBeInTheDocument();
    const select = await screen.findByLabelText('Maximum room');
    await user.selectOptions(select, String(1024 ** 3));
    await waitFor(() => expect(api.attachmentUsage().cap).toBe(1024 ** 3));
    expect(await screen.findByText('0 B used of 1 GB')).toBeInTheDocument();
  });
});
