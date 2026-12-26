import { beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import { closeHomeSearch } from '../../lib/home-search.svelte';
import type { TileInput } from '../../lib/types';

const tile: TileInput = {
  name: 'Concerts',
  icon: '🎵',
  color: null,
  polarity: 'good',
  display_mode: 'abstinence',
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
  closeHomeSearch();
  // jsdom has no Web Animations (the tiles glide into place when the list changes).
  Object.assign(Element.prototype, {
    getAnimations: () => [],
    animate: () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null }),
  });
});

const load = () =>
  loadApp('#/', (api) => {
    const { id } = api.saveTile(tile, []);
    api.saveEvent({ tile_id: id, note: 'Muse, Bercy', occurred_at: '2024-03-02T20:00:00.000Z' });
    api.saveEvent({ tile_id: id, note: 'Muse, festival', occurred_at: '2099-07-01T20:00:00.000Z' });
  });

async function search(text: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Search' }));
  await user.type(screen.getByRole('searchbox', { name: 'Search' }), text);
  return user;
}
const results = () => screen.findByRole('region', { name: 'Events' }, { timeout: 3000 });

describe('events in the home search', () => {
  it('opens a past event on its reading page, and comes back to the results', async () => {
    const { router } = await load();
    const user = await search('muse');
    await user.click(within(await results()).getByRole('button', { name: /Muse, Bercy/ }));
    await waitFor(() => expect(router.route).toMatchObject({ name: 'tile' }));
    await user.click(await screen.findByRole('button', { name: 'Back to the journal' }));
    await waitFor(() => expect(router.route.name).toBe('dashboard'));
    expect(within(await results()).getByText('Muse, Bercy')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('muse');
  });

  it('opens a planned event on its form', async () => {
    const { router } = await load();
    const user = await search('festival');
    await user.click(within(await results()).getByRole('button', { name: /festival/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(router.route.name).toBe('dashboard');
  });

  it('says when nothing matches', async () => {
    await load();
    await search('zzz');
    expect(await screen.findByText('Nothing matches.', {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('is closed again after leaving the home screen another way', async () => {
    const { router } = await load();
    const user = await search('muse');
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(router.route.name).toBe('settings'));
    window.history.back();
    await waitFor(() => expect(router.route.name).toBe('dashboard'));
    expect(screen.queryByRole('searchbox', { name: 'Search' })).not.toBeInTheDocument();
  });
});
