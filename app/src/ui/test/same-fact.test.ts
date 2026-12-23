import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp, goTo } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import type { LifeEvent, TileInput } from '../../lib/types';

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
afterEach(() => vi.unstubAllGlobals());

describe('the same fact seen twice', () => {
  it('links a nearby entry from the dialog, then lets it go', async () => {
    const user = userEvent.setup();
    let id = '';
    await loadApp('#/', (api) => {
      const t = api.saveTile({ ...base }, []);
      const at = new Date(Date.now() - 3_600_000);
      api.saveEvent({ tile_id: t.id, occurred_at: at.toISOString(), note: 'from my watch' });
      api.saveEvent({
        tile_id: t.id,
        occurred_at: new Date(at.getTime() + 120_000).toISOString(),
        note: 'from the app',
      });
      id = t.id;
    });
    goTo(`#/t/${id}`);
    await user.click((await screen.findByText('from my watch')).closest('button')!);
    let dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: /^Same fact as/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('from the app')).not.toBeInTheDocument());

    await user.click(screen.getByText('from my watch').closest('button')!);
    dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Not the same' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('from the app')).toBeInTheDocument();
  });

  it('shows the icon of both sources in the journal, and names only its own calendar in the dialog', async () => {
    const user = userEvent.setup();
    let id = '';
    await loadApp('#/', (api) => {
      const t = api.saveTile({ ...base }, []);
      const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
      const a = api.saveEvent({ tile_id: t.id, occurred_at: at(60), note: 'club run' });
      const b = api.saveEvent({ tile_id: t.id, occurred_at: at(58) });
      const from = (e: LifeEvent, source: object) => ({
        ...e,
        source: JSON.stringify(source),
        updated_at: '9999-01-01T00:00:00.000Z-0000-zz',
      });
      api.merge({
        event: [from(a, { feed: 'f1', cal: 'Club', uid: 'u', note: null }), from(b, { health: 'w', uid: 'u', h: '' })],
      } as never);
      api.linkEvents(a.id, b.id);
      id = t.id;
    });
    goTo(`#/t/${id}`);
    const row = (await screen.findByText('club run')).closest('button')!;
    expect(row).toHaveTextContent('📆');
    expect(row).toHaveTextContent('❤️');
    await user.click(row);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/“Club”/)).toBeInTheDocument();
  });
});
