import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { rawApi } from '../../test/db';
import { goTo } from '../../test/app.svelte';
import { sample } from '../../test/fit';

const gzip = async (b: Uint8Array) =>
  new Uint8Array(
    await new Response(
      new Blob([b as unknown as BlobPart]).stream().pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer(),
  );

const pt = (lat: number, ele: number, min: number, day = 1) =>
  `<trkpt lat="${lat}" lon="2"><ele>${ele}</ele><time>2026-12-0${day}T08:${String(min).padStart(2, '0')}:00Z</time></trkpt>`;
const gpx = (name: string, day: number) =>
  new File(
    [`<gpx><trk><name>${name}</name><trkseg>${pt(48, 100, 0, day)}${pt(48.01, 130, 20, day)}</trkseg></trk></gpx>`],
    `${name}.gpx`,
  );

async function openImport() {
  const user = userEvent.setup();
  const m = await loadApp('#/settings');
  await user.click(await screen.findByRole('button', { name: /^Data/ }));
  return { user, m, input: document.querySelector<HTMLInputElement>('input[type=file]')! };
}

describe('GPX import in Settings', () => {
  it('imports several files at once into a new tile, each with its file attached', async () => {
    const { user, m, input } = await openImport();
    await user.upload(input, [gpx('Monday', 1), gpx('Tuesday', 2)]);
    expect(await screen.findByText('Monday')).toBeInTheDocument();
    expect(screen.getByText('Tuesday')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import 2 track(s)' }));
    await waitFor(() => expect(m.app.tiles.map((t) => t.name)).toEqual(['GPS outings']));
    const api = await rawApi();
    await waitFor(() => expect(api.attachmentUsage().used).toBeGreaterThan(0));
    const events = api.listEvents(m.app.tiles[0].id);
    expect(events).toHaveLength(2);
    expect(Object.keys(events[0].measures ?? {})).toHaveLength(3);
    expect(await screen.findByText(/2 added/)).toBeInTheDocument();
  });

  it('imports the same file again without adding anything', async () => {
    const { user, m, input } = await openImport();
    await user.upload(input, gpx('Monday', 1));
    await user.click(await screen.findByRole('button', { name: 'Import 1 track(s)' }));
    await waitFor(() => expect(m.app.tiles).toHaveLength(1));
    await screen.findByText(/1 added/);
    // Second time: pick the existing tile.
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, gpx('Monday', 1));
    await user.selectOptions(await screen.findByLabelText('Which tile?'), m.app.tiles[0].id);
    await user.click(screen.getByRole('button', { name: 'Import 1 track(s)' }));
    expect(await screen.findByText(/1 already there/)).toBeInTheDocument();
    expect((await rawApi()).listEvents(m.app.tiles[0].id)).toHaveLength(1);
  });

  it('leaves a file the person removed from an entry removed when the same file is imported again', async () => {
    const { user, m, input } = await openImport();
    await user.upload(input, gpx('Monday', 1));
    await user.click(await screen.findByRole('button', { name: 'Import 1 track(s)' }));
    await waitFor(() => expect(m.app.tiles).toHaveLength(1));
    const api = await rawApi();
    await waitFor(() => expect(api.listEvents(m.app.tiles[0].id)).toHaveLength(1));
    const [ev] = api.listEvents(m.app.tiles[0].id);
    await waitFor(() => expect(api.listAttachments(ev.id)).toHaveLength(1));
    // The person removes the file from the entry, then imports the same file again: it stays removed.
    await api.removeAttachment(api.listAttachments(ev.id)[0].id);
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, gpx('Monday', 1));
    await user.selectOptions(await screen.findByLabelText('Which tile?'), m.app.tiles[0].id);
    await user.click(screen.getByRole('button', { name: 'Import 1 track(s)' }));
    expect(await screen.findByText(/1 already there/)).toBeInTheDocument();
    expect(api.listAttachments(ev.id)).toHaveLength(0);
  });

  it('shows which fields of an existing tile take which value', async () => {
    const user = userEvent.setup();
    const m = await loadApp(
      '#/settings',
      (api) =>
        void api.saveTile(
          {
            name: 'Run',
            icon: null,
            color: null,
            polarity: 'good',
            display_mode: 'frequency',
            goal_kind: null,
            goal_count: null,
            goal_period: null,
          },
          [
            { name: 'Distance', unit: 'm' },
            { name: 'Notes', unit: null },
          ],
        ),
    );
    await user.click(await screen.findByRole('button', { name: /^Data/ }));
    await user.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, gpx('Monday', 1));
    expect(await screen.findByText('Distance → Distance')).toBeInTheDocument();
    expect(screen.getByText('Duration → not kept (no suitable measure)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import 1 track(s)' }));
    await waitFor(async () => expect((await rawApi()).listEvents(m.app.tiles[0].id)).toHaveLength(1));
    const [ev] = (await rawApi()).listEvents(m.app.tiles[0].id);
    // 20 minutes of a 1.1 km track, stored in metres.
    expect(Object.values(ev.measures ?? {})[0]).toBeGreaterThan(1000);
  });

  it('tells when several files are not all tracks', async () => {
    const { user, input } = await openImport();
    await user.upload(input, [gpx('A', 1), new File(['x'], 'b.txt')]);
    expect(await screen.findByText(/not all GPX \/ TCX \/ FIT tracks/)).toBeInTheDocument();
  });

  it('lists what it cannot read, and can be cancelled', async () => {
    const { user, input } = await openImport();
    await user.upload(input, [gpx('Good', 1), new File(['<gpx><trk><trkseg/></trk></gpx>'], 'empty.gpx')]);
    expect(await screen.findByText(/1 unreadable file/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Import a file')).toBeInTheDocument();
  });

  it('says so when no file holds a track', async () => {
    const { user, input } = await openImport();
    await user.upload(input, [new File(['<gpx><trk><trkseg/></trk></gpx>'], 'empty.gpx')]);
    expect(await screen.findByText(/No readable track/)).toBeInTheDocument();
  });

  it('imports a gzip-compressed FIT file, attaches it inflated, and shows its route', async () => {
    const { user, m, input } = await openImport();
    await user.upload(input, new File([await gzip(sample())], '123456.fit.gz'));
    expect(await screen.findByText('123456.fit')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import 1 track(s)' }));
    await waitFor(() => expect(m.app.tiles).toHaveLength(1));
    const api = await rawApi();
    await waitFor(() => expect(api.listEvents(m.app.tiles[0].id)).toHaveLength(1));
    const [ev] = api.listEvents(m.app.tiles[0].id);
    await waitFor(() => expect(api.listAttachments(ev.id)).toHaveLength(1));
    const [att] = api.listAttachments(ev.id);
    expect(att).toMatchObject({ name: '123456.fit', kind: 'trace' });
    expect(att.size).toBe(sample().byteLength);

    goTo(`#/t/${m.app.tiles[0].id}`);
    await waitFor(() => expect(document.querySelector('button.ev')).not.toBeNull());
    // The journal shows the route's shape; a tap opens the reading page, with the map.
    await waitFor(() => expect(document.querySelector('.thumb path')).not.toBeNull());
    await user.click(document.querySelector('button.ev')!);
    await user.click(await screen.findByRole('button', { name: 'View track 123456.fit' }));
    expect(await screen.findByRole('slider')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('slider')).toBeNull());

    // In the entry's form: a preview on top, which opens the same viewer.
    await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
    await waitFor(() => expect(document.querySelector('button.preview')).not.toBeNull());
    await user.click(document.querySelector('button.preview')!);
    expect(await screen.findByRole('slider')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    // Removing the file takes the preview away at once.
    await user.click(screen.getByRole('button', { name: 'Remove 123456.fit' }));
    await waitFor(() => expect(document.querySelector('button.preview')).toBeNull());
    await waitFor(() => expect(document.querySelector('.read button.map')).toBeNull());
  });

  it('leaves a compressed file that is not a trace to the usual "unrecognized" message', async () => {
    const { user, input } = await openImport();
    await user.upload(input, new File([await gzip(new TextEncoder().encode('hello'))], 'notes.txt.gz'));
    expect(await screen.findByText(/Unrecognized file/)).toBeInTheDocument();
  });
});
