import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import { makeZip, sampleZip } from '../../test/health';
import { rawApi } from '../../test/db';

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
});

async function open(arrange?: Parameters<typeof loadApp>[1]) {
  const user = userEvent.setup();
  await loadApp('#/settings', arrange);
  await user.click(await screen.findByRole('button', { name: /^Data/ }));
  return user;
}

const panel = () => within(screen.getByRole('group', { name: 'Apple Health' }));

const upload = async (user: ReturnType<typeof userEvent.setup>, blob: Blob, name = 'export.zip') =>
  user.upload(screen.getByLabelText('Import a file'), new File([blob], name, { type: 'application/zip' }));

describe('Apple Health import', () => {
  it('lists what the file holds, previews, then imports into new trackers', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    expect(await screen.findByText(/What do you want to import/)).toBeInTheDocument();
    expect(screen.getByText(/14 elements/)).toBeInTheDocument();
    for (const name of ['Blood pressure', 'Sleep', 'Running']) await user.click(screen.getByRole('checkbox', { name }));
    await user.click(screen.getByRole('checkbox', { name: 'Steps' }));
    await user.click(screen.getByRole('button', { name: 'See the preview' }));

    expect(await screen.findByRole('heading', { name: 'Preview' })).toBeInTheDocument();
    expect(screen.getAllByText('new')).toHaveLength(4);
    expect(screen.getAllByText(/1 ignored \(duplicates or incomplete\)/)).toHaveLength(2);
    // Nothing is written yet.
    expect((await (await rawApi()).listTrackers()).length).toBe(0);

    await user.click(screen.getByRole('button', { name: /^Import 4 entries/ }));
    expect(await screen.findByText(/Import done: 4 entries added/, { selector: '.banner' })).toBeInTheDocument();

    const api = await rawApi();
    const trackers = await api.listTrackers();
    expect(trackers.map((t) => t.name).sort()).toEqual(['Blood pressure', 'Running', 'Sleep', 'Steps']);
    const steps = trackers.find((t) => t.name === 'Steps')!;
    expect((await api.listFields(steps.id)).map((f) => f.name)).toEqual(['Steps']);
    const running = trackers.find((t) => t.name === 'Running')!;
    const fields = await api.listFields(running.id);
    expect(fields.map((f) => f.name)).toEqual(['Distance', 'Duration', 'Energy']);
    const [run] = await api.listEvents(running.id);
    expect(run.measures).toEqual({ [fields[0].id]: 8.4, [fields[1].id]: 47.2, [fields[2].id]: 520 });
    const sleep = trackers.find((t) => t.name === 'Sleep')!;
    expect(sleep.span).toBe(1);
    expect((await api.listEvents(sleep.id))[0].ended_at).toBe('2026-12-02T05:55:00.000Z');
    expect(JSON.parse(run.source!).health).toBe('workout:HKWorkoutActivityTypeRunning');
    expect(JSON.parse((await api.getMeta('health.rules'))!)['bp'].tracker).toBeTruthy();
  });

  it('remembers the choices, and a second import of the same file adds nothing', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    await user.click(await screen.findByRole('checkbox', { name: 'Blood pressure' }));
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    await user.click(await screen.findByRole('button', { name: /^Import 1 entries/ }));
    await screen.findByText(/Import done/, { selector: '.banner' });

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await upload(user, await sampleZip());
    // The type chosen last time is already ticked, and goes to the tracker made then.
    expect(await screen.findByRole('checkbox', { name: 'Blood pressure' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Sleep' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    expect(await screen.findByText(/1 already there/)).toBeInTheDocument();
    expect(screen.queryByText('new')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Import 0 entries/ }));
    await screen.findByText(/Import done: 0 entries added/, { selector: '.banner' });
    expect(await (await rawApi()).listTrackers()).toHaveLength(1);
  });

  it('feeds an existing tracker of the same name, through the fields chosen', async () => {
    let tracker = '';
    const user = await open(async (api) => {
      const t = await api.saveTracker({ name: 'Weight', icon: '⚖️', color: null, polarity: 'neutral', display_mode: 'frequency', goal_kind: null, goal_count: null, goal_period: null }, [{ name: 'Mass', unit: 'kg' }]);
      tracker = t.id;
    });
    await upload(user, await sampleZip());
    await user.click(await screen.findByRole('checkbox', { name: 'Weight' }));
    const row = screen.getByRole('checkbox', { name: 'Weight' }).closest('li')!;
    await user.click(within(row).getByRole('button', { name: /Weight/ }));
    expect(within(row).getByLabelText('Destination tracker')).toHaveValue(tracker);
    expect(within(row).getByLabelText(/^Value/)).toHaveDisplayValue('Mass (kg)');
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    await user.click(await screen.findByRole('button', { name: /^Import 2 entries/ }));
    await screen.findByText(/Import done/, { selector: '.banner' });
    const api = await rawApi();
    expect((await api.listEvents(tracker)).map((e) => Object.values(e.measures!)[0]).sort()).toEqual([72.4, 72.57]);
  });

  it('ticks or unticks every type at once', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    await user.click(await screen.findByRole('button', { name: 'Select all' }));
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBeGreaterThan(3);
    for (const b of boxes) expect(b).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Select none' }));
    for (const b of boxes) expect(b).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'See the preview' })).toBeDisabled();
  });

  it('lets the person change the destination, the grouping and the period', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    const row = (await screen.findByRole('checkbox', { name: 'Steps' })).closest('li')!;
    await user.click(screen.getByRole('checkbox', { name: 'Steps' }));
    await user.click(within(row).getByRole('button', { name: /New tracker/ }));
    expect(within(row).getByText(/Measures created with the tracker: Steps/)).toBeInTheDocument();
    await user.selectOptions(within(row).getByLabelText('Grouping'), 'each');
    await user.type(screen.getByLabelText('From'), '2026-12-03');
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    // Nothing is left of the steps after the 3rd.
    expect(await screen.findByText('+ 0')).toBeInTheDocument();
  });

  it('can be stopped, and says what is wrong with a file', async () => {
    const user = await open();
    await upload(user, new Blob(['hello']), 'notes.zip');
    expect(await screen.findByText(/Unrecognized file/)).toBeInTheDocument();
    await upload(user, new Blob(['PK\x03\x04junk']), 'broken.zip');
    expect(await screen.findByText('This file is not an export.zip from the Health app.')).toBeInTheDocument();
    await upload(user, await makeZip({ 'other.txt': 'x' }));
    expect(await screen.findByText('The zip has no export.xml.')).toBeInTheDocument();
    expect(screen.getByLabelText('Import a file')).toBeInTheDocument();
  });

  it('goes back from the preview and from the list', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    await user.click(await screen.findByRole('checkbox', { name: 'Blood pressure' }));
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    await user.click(await panel().findByRole('button', { name: 'Back' }));
    expect(await screen.findByText(/What do you want to import/)).toBeInTheDocument();
    await user.click(panel().getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.getByLabelText('Import a file')).toBeInTheDocument());
  });

  it('filters the sources', async () => {
    const user = await open();
    await upload(user, await sampleZip());
    await user.click(await screen.findByRole('checkbox', { name: 'Weight' }));
    await user.click(screen.getByRole('button', { name: 'iPhone' }));
    expect(screen.getByRole('button', { name: 'iPhone' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(screen.getByRole('button', { name: 'iPhone' }));
    expect(screen.getByRole('button', { name: 'iPhone' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Withings' }));
    await user.click(screen.getByRole('button', { name: 'Apple Watch' }));
    // All sources off but one each time: ticking the last one back means "all".
    await user.click(screen.getByRole('button', { name: 'See the preview' }));
    expect(await screen.findByText('+ 0')).toBeInTheDocument();
    vi.clearAllMocks();
  });
});
