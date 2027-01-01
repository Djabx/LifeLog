import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '@app/test/app.svelte';
import { FakeServer } from '@app/test/server';
import { makeZip } from '@app/test/zip';
import { rawApi } from '@app/test/db';

const progress = {
  state: 'done',
  phase: 'writing',
  done: 4,
  total: 4,
  added: 4,
  updated: 0,
  unchanged: 0,
  skipped: 0,
  ignored: 2,
  created: [] as unknown[],
  error: null as string | null,
};
const api = vi.hoisted(() => ({ upload: vi.fn(), run: vi.fn(), status: vi.fn() }));
vi.mock('./server', async (orig) => ({
  ...(await orig<typeof import('./server')>()),
  ...api,
}));
vi.mock('@app/lib/sync/client', async (orig) => ({
  ...(await orig<typeof import('@app/lib/sync/client')>()),
  syncNow: vi.fn(),
}));
import HealthImport from './HealthImport.svelte';
import Toasts from '@app/ui/components/Toasts.svelte';
import { app } from '@app/lib/state.svelte';
import { syncNow } from '@app/lib/sync/client';

const type = (key: string, count: number, unit = '') => ({
  key,
  count,
  first: '2026-12-01T08:00:00.000Z',
  last: '2026-12-03T08:00:00.000Z',
  sources: ['iPhone'],
  unit,
});
const scan = {
  total: 20,
  sources: ['iPhone', 'Watch'],
  types: [
    type('HKQuantityTypeIdentifierStepCount', 10, 'count'),
    type('HKQuantityTypeIdentifierBodyMass', 2, 'kg'),
    type('workout:HKWorkoutActivityTypeRunning', 1),
    type('sleep', 4),
    type('bp', 3),
  ],
};
const file = new File(['x'], 'export.zip');

beforeEach(() => {
  new FakeServer().install();
  api.upload.mockResolvedValue({ id: 'j1', scan });
  api.run.mockResolvedValue(undefined);
  api.status.mockResolvedValue(progress);
});
afterEach(() => vi.clearAllMocks());

describe('Apple Health import through the server', () => {
  it('sends the file, lists what it holds, and sends the choices', async () => {
    const user = userEvent.setup();
    const onclose = vi.fn();
    render(HealthImport, { file, onclose });
    expect(await screen.findByText(/What do you want to import/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Import 0 type/ })).toBeDisabled();
    for (const name of ['Steps', 'Running', 'Sleep']) await user.click(screen.getByRole('checkbox', { name }));
    await user.type(screen.getByLabelText('From'), '2026-12-02');
    await user.click(screen.getByRole('button', { name: /^Import 3 type/ }));
    await waitFor(() => expect(api.run).toHaveBeenCalled());
    const [id, req] = api.run.mock.calls[0];
    expect(id).toBe('j1');
    expect(Object.keys(req.mapping).sort()).toEqual([
      'HKQuantityTypeIdentifierStepCount',
      'sleep',
      'workout:HKWorkoutActivityTypeRunning',
    ]);
    const steps = req.mapping.HKQuantityTypeIdentifierStepCount;
    expect(steps).toMatchObject({ aggregation: 'day-sum', span: false });
    expect(steps.create).toMatchObject({ name: 'Steps', group: 'Apple Health' });
    expect(steps.create.fields).toEqual([{ slot: 'value', name: 'Steps', unit: null }]);
    expect(req.mapping.sleep.span).toBe(true);
    expect(
      req.mapping['workout:HKWorkoutActivityTypeRunning'].create.fields.map((f: { slot: string }) => f.slot),
    ).toEqual(['distance', 'duration', 'energy']);
    expect(req.filter).toEqual({ from: '2026-12-02', to: undefined, sources: [] });
    expect(req.restore_erased).toBeUndefined();
    expect(await screen.findByText(/Import done: 4 events added/, { selector: '.banner' })).toBeInTheDocument();
    expect(screen.getByText(/2 ignored/)).toBeInTheDocument();
    // The choices are remembered for the next import, with the tiles the server made.
    const rules = JSON.parse((await (await rawApi()).getMeta('health.rules'))!);
    expect(Object.keys(rules).sort()).toEqual([
      'HKQuantityTypeIdentifierStepCount',
      'sleep',
      'workout:HKWorkoutActivityTypeRunning',
    ]);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onclose).toHaveBeenCalled();
  });

  it('asks the server to lift the erasures when the box is ticked', async () => {
    const user = userEvent.setup();
    render(HealthImport, { file, onclose: vi.fn() });
    await screen.findByText(/What do you want to import/);
    // The earlier import is remembered: Steps may come ticked already.
    const steps = screen.getByRole('checkbox', { name: 'Steps' }) as HTMLInputElement;
    if (!steps.checked) await user.click(steps);
    await user.click(screen.getByRole('checkbox', { name: /Also bring back the samples I had erased for good/ }));
    await user.click(screen.getByRole('button', { name: /^Import \d+ type/ }));
    await waitFor(() => expect(api.run).toHaveBeenCalled());
    expect(api.run.mock.calls[0][1].restore_erased).toBe(true);
  });

  it('feeds an existing tile of the same name through the fields chosen, and follows a run still going', async () => {
    let tile = '';
    let field = '';
    await loadApp('#/settings', async (a) => {
      const t = await a.saveTile(
        {
          name: 'Weight',
          icon: '⚖️',
          color: null,
          polarity: 'neutral',
          display_mode: 'frequency',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
        [
          { name: 'Girth', unit: 'cm' },
          { name: 'Mass', unit: '[lb_av]' },
        ],
      );
      tile = t.id;
      field = (await a.listFields(t.id))[1].id;
    });
    await waitFor(() => expect(app.tiles.length).toBe(1));
    api.status
      .mockResolvedValueOnce({ ...progress, state: 'running', phase: 'writing', done: 1 })
      .mockResolvedValue(progress);
    const user = userEvent.setup();
    render(HealthImport, { file, onclose: () => {} });
    await user.click(await screen.findByRole('checkbox', { name: 'Weight' }));
    // Kilograms can go to a field in pounds, not to one in centimetres.
    await user.click(screen.getByRole('button', { name: /^Weight/ }));
    expect(screen.getByRole('option', { name: 'Mass (lb)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Girth/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Import 1 type/ }));
    await waitFor(() => expect(api.run).toHaveBeenCalled());
    const m = api.run.mock.calls[0][1].mapping.HKQuantityTypeIdentifierBodyMass;
    expect(m).toMatchObject({ tile_id: tile, fields: { value: field }, aggregation: 'each' });
    await screen.findByText(/Import done/, { selector: '.banner' }, { timeout: 4000 });
  });

  it('ticks or unticks every type at once, and filters the sources', async () => {
    const user = userEvent.setup();
    render(HealthImport, { file, onclose: () => {} });
    await user.click(await screen.findByRole('button', { name: 'Select all' }));
    for (const b of screen.getAllByRole('checkbox', { name: /^(?!Also bring back)/ })) expect(b).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Select none' }));
    for (const b of screen.getAllByRole('checkbox', { name: /^(?!Also bring back)/ })) expect(b).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'iPhone' }));
    expect(screen.getByRole('button', { name: 'iPhone' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: 'iPhone' }));
    expect(screen.getByRole('button', { name: 'iPhone' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('lets the person pick a tile, with the amounts it takes', async () => {
    const user = userEvent.setup();
    render(HealthImport, { file, onclose: () => {} });
    const row = (await screen.findByRole('checkbox', { name: 'Steps' })).closest('li')!;
    await user.click(within(row).getByRole('button', { name: /New tile/ }));
    expect(within(row).getByText(/Measures created with the tile: Steps/)).toBeInTheDocument();
    await user.selectOptions(within(row).getByLabelText('Grouping'), 'each');
    expect(within(row).getByLabelText('Grouping')).toHaveValue('each');
  });

  it('says what went wrong', async () => {
    api.upload.mockRejectedValue(new Error('This export is too big'));
    const onclose = vi.fn();
    render(Toasts);
    render(HealthImport, { file, onclose });
    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(await screen.findByText('This export is too big')).toBeInTheDocument();
  });

  it('can be cancelled while the file is being sent', async () => {
    api.upload.mockReturnValue(new Promise(() => {}));
    const onclose = vi.fn();
    render(HealthImport, { file, onclose });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onclose).toHaveBeenCalled();
  });

  it('shows a failed run', async () => {
    vi.mocked(syncNow).mockClear();
    api.status.mockResolvedValue({ ...progress, state: 'failed', error: 'unknown tile' });
    const user = userEvent.setup();
    const onclose = vi.fn();
    render(Toasts);
    render(HealthImport, { file, onclose });
    await user.click(await screen.findByRole('button', { name: 'Select none' }));
    await user.click(screen.getByRole('checkbox', { name: 'Weight' }));
    await user.click(screen.getByRole('button', { name: /^Import 1 type/ }));
    await waitFor(() => expect(onclose).toHaveBeenCalled(), { timeout: 4000 });
    expect(await screen.findByText('unknown tile')).toBeInTheDocument();
    // Tiles it made before it stopped are brought here, for a second import to find them.
    await waitFor(() => expect(syncNow).toHaveBeenCalled());
  });
});

describe('Apple Health file in Settings without a server', () => {
  it('says the import needs a server', async () => {
    const server = new FakeServer();
    server.health = null;
    server.install();
    const user = userEvent.setup();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /^Data|^Données/ }));
    await user.upload(
      screen.getByLabelText('Import a file'),
      new File([await makeZip({ 'apple_health_export/export.xml': '<HealthData/>' })], 'export.zip', {
        type: 'application/zip',
      }),
    );
    expect(await screen.findByText(/needs a LifeLog server/)).toBeInTheDocument();
  });
});
