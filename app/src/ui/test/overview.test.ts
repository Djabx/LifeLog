import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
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
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  const server = new FakeServer();
  server.health = null;
  server.install();
});
afterEach(() => vi.useRealTimers());

function data(api: Api) {
  const run = api.saveTile({ ...base, grp: 'Sport' }, [{ name: 'Distance', unit: 'km' }]);
  const [km] = api.listFields(run.id);
  for (const [day, d] of [
    ['2025-12-05', 3],
    ['2026-11-04', 4],
    ['2026-12-02', 5],
    ['2026-12-09', 14],
  ] as const)
    api.saveEvent({ tile_id: run.id, occurred_at: `${day}T10:00:00Z`, measures: { [km.id]: d } });
  const smoke = api.saveTile({ ...base, name: 'Smoke', icon: '🚬', polarity: 'bad' }, []);
  api.saveEvent({ tile_id: smoke.id, occurred_at: '2026-12-10T10:00:00Z' });
  const sleep = api.saveTile({ ...base, name: 'Sleep', icon: '😴', span: 1 }, []);
  for (const d of ['02', '03'])
    api.saveEvent({
      tile_id: sleep.id,
      occurred_at: `2026-12-${d}T00:00:00Z`,
      ended_at: `2026-12-${d}T07:00:00Z`,
    });
}

describe('overview', () => {
  it('opens from the home screen and sums up the month', async () => {
    const user = userEvent.setup();
    await loadApp('#/', data);
    await user.click(await screen.findByRole('button', { name: 'Overview' }));
    expect(await screen.findByRole('heading', { name: 'December 2026' })).toBeInTheDocument();
    const run = screen.getByRole('button', { name: /Run/ });
    expect(run).toHaveTextContent('19 km');
    expect(run).toHaveTextContent('+1 · +15 km compared with November');
    expect(screen.getByRole('button', { name: /Sleep/ })).toHaveTextContent('2 periods');
    expect(screen.getByRole('button', { name: /Smoke/ })).toHaveTextContent('longest without');
    const highlights = screen.getByRole('region', { name: 'Highlights' });
    expect(within(highlights).getByText('Run: best distance of the month')).toBeInTheDocument();
    expect(within(highlights).getByText('Smoke: longest break')).toBeInTheDocument();
    expect(within(highlights).getByText('Sleep: the longest')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next period' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /Sport/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Smoke/ })).not.toBeInTheDocument());
  });

  it('walks back through months and switches to the year', async () => {
    const user = userEvent.setup();
    await loadApp('#/overview/month', data);
    await user.click(await screen.findByRole('button', { name: 'Previous period' }));
    expect(await screen.findByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Year' }));
    expect(await screen.findByRole('heading', { name: '2026' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Run/ })).toHaveTextContent('+2 · +20 km compared with 2025');
    expect(screen.getByText(/compared with 01\/01\/2025–26\/12\/2025/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Run/ }));
    expect(location.hash).toMatch(/^#\/t\//);
  });

  it('keeps the chosen tag from one period to the next and on the way back from a tile', async () => {
    const user = userEvent.setup();
    await loadApp('#/overview/month', (api) => {
      const run = api.saveTile({ ...base, grp: 'Été & sport' }, []);
      api.saveEvent({ tile_id: run.id, occurred_at: '2026-11-04T10:00:00Z' });
      api.saveEvent({ tile_id: run.id, occurred_at: '2026-12-04T10:00:00Z' });
      const smoke = api.saveTile({ ...base, name: 'Smoke' }, []);
      api.saveEvent({ tile_id: smoke.id, occurred_at: '2026-11-10T10:00:00Z' });
    });
    const chip = () => screen.findByRole('button', { name: /Été & sport/ });
    await user.click(await chip());
    await waitFor(async () => expect(await chip()).toHaveAttribute('aria-pressed', 'true'));
    await user.click(screen.getByRole('button', { name: 'Previous period' }));
    await screen.findByRole('heading', { name: 'November 2026' });
    expect(await chip()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Smoke/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Run/ }));
    await waitFor(() => expect(location.hash).toMatch(/^#\/t\//));
    history.back();
    await screen.findByRole('heading', { name: 'November 2026' });
    expect(await chip()).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(await screen.findByRole('button', { name: /Smoke/ })).toBeInTheDocument();
  });

  it('shows the home chips, favorites first, and filters by them', async () => {
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      data(api);
      api.setPinned([api.listTiles().find((tr) => tr.name === 'Smoke')!.id], true);
    });
    const chips = () =>
      within(screen.getByRole('navigation', { name: 'Tags' }))
        .getAllByRole('button')
        .map((b) => b.textContent!.replace(/\s+/g, ' ').trim());
    await screen.findByRole('navigation', { name: 'Tags' });
    const home = chips();
    await user.click(screen.getByRole('button', { name: 'Overview' }));
    await screen.findByRole('heading', { name: 'December 2026' });
    expect(chips()).toEqual(home);
    expect(home[0]).toContain('Favorites');

    await user.click(screen.getByRole('button', { name: /Favorites/ }));
    expect(screen.getByRole('button', { name: /longest without/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Run/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /No tag/ }));
    expect(screen.getByRole('button', { name: /periods/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /longest without/ })).not.toBeInTheDocument();
  });

  it('opens on the chip chosen on the home screen', async () => {
    const user = userEvent.setup();
    localStorage.setItem('lifelog.homeGroup', 'Sport');
    await loadApp('#/', data);
    await user.click(await screen.findByRole('button', { name: 'Overview' }));
    await screen.findByRole('heading', { name: 'December 2026' });
    expect(screen.getByRole('button', { name: /Sport/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Smoke/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(await screen.findByRole('button', { name: /Smoke/ })).toBeInTheDocument();
  });

  it('says when a period is empty', async () => {
    await loadApp('#/overview/month/2026-03', data);
    expect(await screen.findByText('Nothing logged over this period.')).toBeInTheDocument();
  });
});
