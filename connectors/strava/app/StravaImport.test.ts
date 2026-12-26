import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';

const progress = {
  state: 'done',
  done: 3,
  total: 3,
  added: 2,
  updated: 0,
  unchanged: 1,
  skipped: 0,
  no_file: 0,
  unreadable: 0,
  unreadable_names: [],
  tiles_created: 1,
  files_kept: 2,
  files_dropped: 0,
  error: null,
};
const strava = vi.hoisted(() => ({
  upload: vi.fn(),
  run: vi.fn(),
  status: vi.fn(),
}));
vi.mock('./io', async (orig) => ({
  ...(await orig<typeof import('./io')>()),
  ...strava,
}));
vi.mock('@app/lib/sync/client', () => ({ syncNow: vi.fn() }));
import StravaImport from './StravaImport.svelte';

const file = new File(['x'], 'export.zip');
const summary = {
  activities: 3,
  with_file: 2,
  types: [
    { type: 'Run', count: 2, with_file: 2 },
    { type: 'Yoga', count: 1, with_file: 0 },
  ],
  first: '2026-12-01T08:00:00Z',
  last: '2026-12-03T08:00:00Z',
};

afterEach(() => vi.clearAllMocks());

describe('StravaImport', () => {
  it('lets each type go to a tile, runs, and shows the result', async () => {
    strava.upload.mockResolvedValue({ id: 'j1', summary });
    strava.run.mockResolvedValue(undefined);
    strava.status.mockResolvedValue(progress);
    const onclose = vi.fn();
    render(StravaImport, { file, onclose });
    await screen.findByText('Run');
    await fireEvent.change(screen.getByLabelText('Yoga'), { target: { value: 'skip' } });
    await fireEvent.click(screen.getByRole('button', { name: /Importer|Import$/ }));
    await waitFor(() => expect(strava.run).toHaveBeenCalled());
    const [id, mapping, keep] = strava.run.mock.calls[0];
    expect(id).toBe('j1');
    expect(Object.keys(mapping)).toEqual(['Run']);
    expect(mapping.Run.create.name).toBe('Run');
    expect(keep).toBe(true);
    await screen.findByText(/2 ajoutée|2 added/);
    await fireEvent.click(screen.getByRole('button', { name: /Fermer|Close/ }));
    expect(onclose).toHaveBeenCalled();
  });

  it('shows the server error', async () => {
    strava.upload.mockRejectedValue(new Error('not a Strava export'));
    render(StravaImport, { file, onclose: () => {} });
    await screen.findByText('not a Strava export');
  });

  it('follows a run that is still going, then shows a failure', async () => {
    strava.upload.mockResolvedValue({ id: 'j1', summary });
    strava.run.mockResolvedValue(undefined);
    strava.status
      .mockResolvedValueOnce({ ...progress, state: 'running', done: 1 })
      .mockResolvedValue({ ...progress, state: 'failed', error: '{"code":"import.tile_gone","args":{},"text":"x"}' });
    render(StravaImport, { file, onclose: () => {} });
    await screen.findByText('Run');
    await fireEvent.click(screen.getByRole('button', { name: /Importer|Import$/ }));
    await screen.findByText(/Import the file again|Réimporte le fichier/, {}, { timeout: 4000 });
  });

  it('can be cancelled while the zip is being sent', async () => {
    strava.upload.mockReturnValue(new Promise(() => {}));
    const onclose = vi.fn();
    render(StravaImport, { file, onclose });
    await fireEvent.click(await screen.findByRole('button', { name: /Annuler|Cancel/ }));
    expect(onclose).toHaveBeenCalled();
  });
});
