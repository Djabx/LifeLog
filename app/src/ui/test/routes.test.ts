import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/svelte';
import { loadApp } from '../../test/app.svelte';
import type { Api } from '../../lib/db/api';
import { forgetRoutesView } from '../screens/Routes.svelte';

const enc = (s: string) => new TextEncoder().encode(s);
const gpx = (lat: number, lon = 2) =>
  `<gpx><trk><trkseg>${[0, 1, 2, 3].map((i) => `<trkpt lat="${lat + i * 0.001}" lon="${lon}"><time>2026-12-01T08:0${i}:00Z</time></trkpt>`).join('')}</trkseg></trk></gpx>`;

/** What a tile takes besides its name. */
const base = {
  icon: null,
  color: null,
  polarity: 'good' as const,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

async function outing(api: Api, tile: string, day: string, file: string) {
  const event = await api.saveEvent({ tile_id: tile, occurred_at: `${day}T08:00:00.000Z` });
  await api.addAttachment(event.id, { name: `${day}.gpx`, mime: 'application/gpx+xml', bytes: enc(file) });
  return event;
}

async function arrange(api: Api) {
  const run = await api.saveTile({ ...base, name: 'Run', icon: '🏃' }, []);
  const ride = await api.saveTile({ ...base, name: 'Ride', icon: '🚴' }, []);
  await outing(api, run.id, '2026-12-01', gpx(48));
  await outing(api, run.id, '2026-12-02', gpx(48) + ' ');
  await outing(api, ride.id, '2026-12-03', gpx(48.0005));
  await outing(api, ride.id, '2026-12-04', '<gpx><trk><trkseg/></trk></gpx>');
}

afterEach(forgetRoutesView);

describe('the map of every route', () => {
  it('has its button on the home screen only once an entry has a route', async () => {
    await loadApp('#/', (api) => {
      api.saveTile({ ...base, name: 'Coffee' }, []);
    });
    await screen.findByText('Coffee');
    expect(screen.queryByRole('button', { name: 'Route map' })).toBeNull();
  });

  it('reads the files, draws the stretches, filters by tile and lists the outings of a place', async () => {
    const app = await loadApp('#/', arrange);
    await fireEvent.click(await screen.findByRole('button', { name: 'Route map' }));
    await screen.findByText(/^3 outings/);
    await waitFor(() => expect(app.container.querySelector('.routes g path[d^="M"]')).toBeTruthy());

    await fireEvent.click(screen.getByRole('button', { name: /Ride/ }));
    await screen.findByText(/^2 outings/);
    await fireEvent.click(screen.getByRole('button', { name: /Ride/ }));
    await screen.findByText(/^3 outings/);

    // jsdom gives the map its default size and every pointer the same corner: tap the middle.
    const map = screen.getByRole('img', { name: 'Map of every route' });
    map.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
    for (const type of ['pointerdown', 'pointerup']) {
      await fireEvent(map, new MouseEvent(type, { clientX: 160, clientY: 180, bubbles: true }));
    }
    await screen.findByText('Here: 3 outings');
    expect(app.container.querySelectorAll('.sheet li')).toHaveLength(3);
    await fireEvent.click(app.container.querySelector('.sheet li button')!);
    await waitFor(() => expect(app.router.route.name).toBe('tile'));
  });

  it('marks the places when far away, and goes to the one tapped', async () => {
    const app = await loadApp('#/map', arrange);
    await screen.findByText(/^3 outings/);
    expect(app.container.querySelector('.place')).toBeNull();
    for (let i = 0; i < 12; i++) await fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    await waitFor(() => expect(app.container.querySelector('.place text')?.textContent?.trim()).toBe('3'));

    const map = screen.getByRole('img', { name: 'Map of every route' });
    map.getBoundingClientRect = () => ({ left: 0, top: 0 }) as DOMRect;
    const [x, y] = app.container
      .querySelector('.place')!
      .getAttribute('transform')!
      .match(/[\d.]+/g)!
      .map(Number);
    for (const type of ['pointerdown', 'pointerup']) {
      await fireEvent(map, new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
    }
    await waitFor(() => expect(app.container.querySelector('.place')).toBeNull());
  });

  it('makes one dot of places that would cover each other', async () => {
    const app = await loadApp('#/map', async (api) => {
      const run = api.saveTile({ ...base, name: 'Run' }, []);
      await outing(api, run.id, '2026-12-01', gpx(48));
      await outing(api, run.id, '2026-12-02', gpx(48.6));
    });
    await screen.findByText(/^2 outings/);
    const zoomOut = async (times: number) => {
      for (let i = 0; i < times; i++) await fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    };
    const shown = () => [...app.container.querySelectorAll('.place text')].map((t) => t.textContent?.trim());
    await zoomOut(16);
    await waitFor(() => expect(shown()).toEqual(['2']));
  });

  it('says so when no outing is left', async () => {
    await loadApp('#/map', arrange);
    await fireEvent.click(await screen.findByRole('button', { name: /Run/ }));
    await fireEvent.click(screen.getByRole('button', { name: /Ride/ }));
    await screen.findByText(/No outing with a route/);
  });
});
