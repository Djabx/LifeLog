import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { goTo, loadApp } from '../../test/app.svelte';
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

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
});

afterEach(() => vi.restoreAllMocks());

/** Four runs in March 2026 (5, 6, 7 and 10 km), noted « run 1 » to « run 4 ». */
function runs(api: Api) {
  const t = api.saveTile({ ...base }, [
    { name: 'Distance', unit: 'km' },
    { name: 'Time', unit: 'min' },
    { name: 'Feeling', unit: '★' },
  ]);
  const [km, min, star] = api.listFields(t.id);
  const ids = [5, 6, 7, 10].map(
    (d, i) =>
      api.saveEvent({
        tile_id: t.id,
        occurred_at: `2026-03-0${i + 2}T12:00:00.000Z`,
        measures: { [km.id]: d, [min.id]: d * 6, [star.id]: 4 },
        note: `run ${i + 1}`,
      }).id,
  );
  return { id: t.id, ids };
}

async function open(arrange: (api: Api) => { id: string; ids?: string[] }) {
  let made: { id: string; ids?: string[] } = { id: '' };
  const m = await loadApp('#/', (api) => void (made = arrange(api)));
  goTo(`#/t/${made.id}`);
  await screen.findByRole('button', { name: 'Edit' });
  return { ...m, ...made, user: userEvent.setup() };
}
const note = () => document.querySelector('.read .note')?.textContent;
const page = () => document.querySelector<HTMLElement>('.read')!;

describe('the reading page of an entry', () => {
  it('opens from the journal, grouped by month, and shows the figures and the comparison', async () => {
    const { user } = await open(runs);
    expect(screen.getByRole('heading', { name: 'March 2026' })).toBeInTheDocument();
    expect(screen.getByText('4 times · 28 km')).toBeInTheDocument();
    await user.click(screen.getByText('run 4'));
    await waitFor(() => expect(note()).toBe('run 4'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const figures = [...document.querySelectorAll('.figures div')].map((d) =>
      d.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(figures).toEqual(['10 km Distance', '1 h Time', '★★★★☆ Feeling', '10 km/h Average speed']);
    expect(screen.getByText('3 km above the month’s average')).toBeInTheDocument();
  });

  it('moves with the buttons, the bars, the arrow keys and a swipe, and goes back to the journal', async () => {
    const { user, router } = await open(runs);
    await user.click(screen.getByText('run 4'));
    await waitFor(() => expect(note()).toBe('run 4'));
    expect(screen.getByRole('button', { name: 'The latest one' })).toBeDisabled();

    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: /^‹/ }));
    await waitFor(() => expect(note()).toBe('run 3'));
    expect(screen.getByText('In line with the month’s average')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /5 km$/ }));
    await waitFor(() => expect(note()).toBe('run 1'));
    expect(screen.getByText('2 km below the month’s average')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'The first one' })).toBeDisabled();

    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(note()).toBe('run 2'));
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(note()).toBe('run 1'));

    const swipe = async (x0: number, x1: number, y1 = 100) => {
      await fireEvent.touchStart(page(), { touches: [{ clientX: x0, clientY: 100 }] });
      await fireEvent.touchEnd(page(), { changedTouches: [{ clientX: x1, clientY: y1 }] });
    };
    await swipe(300, 100);
    await waitFor(() => expect(note()).toBe('run 2'));
    // A scroll, and the phone's own back gesture from the edge, change nothing.
    await swipe(300, 200, 400);
    await swipe(5, 300);
    await swipe(300, 290);
    expect(router.route).toMatchObject({ event: expect.any(String) });
    expect(note()).toBe('run 2');
    await swipe(100, 300);
    await waitFor(() => expect(note()).toBe('run 1'));

    // One step back, however many entries were read.
    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await waitFor(() => expect(document.querySelector('.read')).toBeNull());
    expect(router.route).toEqual({ name: 'tile', id: expect.any(String) });
  });

  it('moves the focus to the entry read, keeps it on the button pressed, and gives it back to the journal', async () => {
    const { user } = await open(runs);
    const row = () => screen.getByText('run 3').closest('button');
    await user.click(row()!);
    const title = await screen.findByRole('heading', { level: 2, name: /4 March/ });
    await waitFor(() => expect(title).toHaveFocus());
    expect(title).toHaveAttribute('aria-live', 'polite');

    const older = within(screen.getByRole('navigation')).getAllByRole('button')[0];
    await user.click(older);
    await waitFor(() => expect(note()).toBe('run 2'));
    expect(older).toHaveFocus();
    // Nothing older: the button can no longer hold the focus.
    await user.click(older);
    await waitFor(() => expect(note()).toBe('run 1'));
    await waitFor(() => expect(title).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await waitFor(() => expect(row()).toHaveFocus());
  });

  it('opens from a link, and falls back on the tile when the entry is gone', async () => {
    const { id, ids, user, router } = await open(runs);
    goTo(`#/t/${id}/e/${ids![1]}`);
    await waitFor(() => expect(note()).toBe('run 2'));
    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await waitFor(() => expect(router.route).toEqual({ name: 'tile', id }));
    goTo(`#/t/${id}/e/nope`);
    await waitFor(() => expect(router.route).toEqual({ name: 'tile', id }));
  });

  it('keeps the form one tap away for a tile with nothing to read, and for a planned entry', async () => {
    const { user } = await open((api) => {
      const t = api.saveTile({ ...base, name: 'Coffee' }, []);
      api.saveEvent({ tile_id: t.id, note: 'espresso' });
      return t;
    });
    await user.click(screen.getByText('espresso'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(document.querySelector('.read')).toBeNull();
  });

  it('reads a period, with its length and its files', async () => {
    const { user } = await open((api) => {
      const t = api.saveTile({ ...base, name: 'Sleep', span: 1 }, []);
      for (const d of [2, 3]) {
        const e = api.saveEvent({
          tile_id: t.id,
          occurred_at: `2026-03-0${d}T00:00:00.000Z`,
          ended_at: `2026-03-0${d}T07:30:00.000Z`,
          note: `night ${d}`,
        });
        void api.addAttachment(e.id, { name: 'dream.txt', mime: 'text/plain', bytes: new Uint8Array([d]) });
      }
      return t;
    });
    await user.click(screen.getByText('night 3'));
    await waitFor(() => expect(note()).toBe('night 3'));
    expect(document.querySelector('.figures')).toHaveTextContent('7 h 30');
    expect(document.querySelectorAll('.bars button')).toHaveLength(2);
    expect(await screen.findByRole('button', { name: 'Download dream.txt' })).toBeInTheDocument();
  });

  it('shows a recorded duration rather than its own, for a period that has both', async () => {
    const { user } = await open((api) => {
      const t = api.saveTile({ ...base, span: 1 }, [{ name: 'Duration', unit: 'min' }]);
      const [f] = api.listFields(t.id);
      api.saveEvent({
        tile_id: t.id,
        occurred_at: '2026-03-02T10:00:00.000Z',
        ended_at: '2026-03-02T11:00:00.000Z',
        measures: { [f.id]: 50 },
        note: 'paused',
      });
      return t;
    });
    expect(screen.getByText('Once')).toBeInTheDocument();
    await user.click(screen.getByText('paused'));
    await waitFor(() => expect(note()).toBe('paused'));
    expect([...document.querySelectorAll('.figures dd')].map((d) => d.textContent)).toEqual(['50 min']);
  });

  it('keeps one heading per month when time zones shuffle the days around its end', async () => {
    await open((api) => {
      const t = api.saveTile({ ...base }, [{ name: 'Distance', unit: 'km' }]);
      const at = (occurred_at: string, tz_offset: number) => api.saveEvent({ tile_id: t.id, occurred_at, tz_offset });
      at('2026-01-31T23:30:00.000Z', 0);
      at('2026-01-31T23:00:00.000Z', 120);
      at('2026-01-20T12:00:00.000Z', 0);
      return t;
    });
    expect(screen.getAllByRole('heading', { name: 'January 2026' })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { name: 'February 2026' })).toHaveLength(1);
  });

  it('opens the form for a running period picked in the calendar', async () => {
    const { user } = await open((api) => {
      const t = api.saveTile({ ...base, name: 'Sleep', span: 1 }, []);
      api.saveEvent({ tile_id: t.id, note: 'dozing', occurred_at: new Date().toISOString() });
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    await waitFor(() => expect(document.querySelector('.sq.today')).not.toBeNull());
    await user.click(document.querySelector('.sq.today')!);
    await user.click(await screen.findByText(/dozing/));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(document.querySelector('.read')).toBeNull();
  });

  it('says why a route cannot be drawn', async () => {
    const { user } = await open((api) => {
      const t = api.saveTile({ ...base }, [{ name: 'Distance', unit: 'km' }]);
      const e = api.saveEvent({ tile_id: t.id, occurred_at: '2026-03-02T12:00:00.000Z', note: 'treadmill' });
      const gpx = '<gpx version="1.1"><trk><trkseg></trkseg></trk></gpx>';
      void api.addAttachment(e.id, { name: 'indoor.gpx', mime: '', bytes: new TextEncoder().encode(gpx) });
      return t;
    });
    await user.click(screen.getByText('treadmill'));
    expect(await screen.findByText('This track has no position.')).toBeInTheDocument();
  });

  it('says a route out of reach is not lost, and reads it again on demand', async () => {
    const gpx =
      '<gpx version="1.1"><trk><trkseg><trkpt lat="45.1" lon="5.1"/><trkpt lat="45.2" lon="5.2"/></trkseg></trk></gpx>';
    const { user, sync } = await open((api) => {
      const t = api.saveTile({ ...base }, [{ name: 'Distance', unit: 'km' }]);
      const e = api.saveEvent({ tile_id: t.id, occurred_at: '2026-03-02T12:00:00.000Z', note: 'far away' });
      void api.addAttachment(e.id, { name: 'far.gpx', mime: '', bytes: new TextEncoder().encode(gpx) });
      return t;
    });
    Object.assign(sync, { mode: 'server', user: { id: 'u', display_name: null } });
    vi.spyOn(await rawApi(), 'readAttachment').mockResolvedValue(null);
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    await user.click(screen.getByText('far away'));
    expect(await screen.findByText(/your server did not answer/)).toBeInTheDocument();
    expect(screen.queryByText(/no longer on this device/)).toBeNull();

    fetched.mockImplementation(async () => new Response(gpx));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    const map = await screen.findByRole('button', { name: 'View track far.gpx' });
    await waitFor(() => expect(within(map).getByRole('img', { name: 'Route outline' })).toBeInTheDocument());

    // The full-screen viewer reads the file itself: same message, same way out.
    fetched.mockRejectedValue(new TypeError('offline'));
    await user.click(map);
    const viewer = within(document.querySelector<HTMLElement>('dialog.viewer')!);
    expect(await viewer.findByText(/your server did not answer/)).toBeInTheDocument();
    fetched.mockImplementation(async () => new Response(gpx));
    await user.click(viewer.getByRole('button', { name: 'Try again', hidden: true }));
    expect(await viewer.findByRole('application', { name: 'Route outline', hidden: true })).toBeInTheDocument();
  });
});
