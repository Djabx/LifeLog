import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { goTo, loadApp } from '../../test/app.svelte';
import { rawApi } from '../../test/db';
import { FakeServer } from '../../test/server';

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
});
afterEach(() => vi.unstubAllGlobals());

/** A tile with a distance and an energy, and one past event that only knows its distance. */
async function open() {
  const user = userEvent.setup();
  let id = '';
  await loadApp('#/', (api) => {
    const t = api.saveTile(
      {
        name: 'Run',
        icon: '🏃',
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      },
      [
        { name: 'Distance', unit: 'km' },
        { name: 'Energy', unit: 'kcal' },
      ],
    );
    const [km] = api.listFields(t.id);
    const at = new Date(Date.now() - 3_600_000).toISOString();
    api.saveEvent({ tile_id: t.id, occurred_at: at, note: 'from my watch', measures: { [km.id]: 6.36 } });
    id = t.id;
  });
  goTo(`#/t/${id}`);
  await user.click((await screen.findByText('from my watch')).closest('button')!);
  await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
  return { user, id, dialog: await screen.findByRole('dialog') };
}

describe('a past event whose source does not know a measure', () => {
  it('saves with that measure empty, but does not lose the one it has', async () => {
    const { user, id, dialog } = await open();
    const energy = within(dialog).getByRole('textbox', { name: /Energy/ });
    const distance = within(dialog).getByRole('textbox', { name: /Distance/ });
    expect(energy).not.toBeRequired();
    expect(distance).toBeRequired();

    const note = within(dialog).getByRole('textbox', { name: /Note/ });
    await user.clear(note);
    await user.type(note, 'edited');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const api = await rawApi();
    const [km] = api.listFields(id);
    expect(api.listEvents(id)[0]).toMatchObject({ note: 'edited', measures: { [km.id]: 6.36 } });
  });

  it.each([
    ['without an end', null],
    ['with a planned end', 3_600_000],
  ])('still asks for every measure of a running period %s once it is stopped', async (_, left) => {
    let id = '';
    const user = userEvent.setup();
    await loadApp('#/', (api) => {
      const t = api.saveTile(
        {
          name: 'Sleep',
          icon: '😴',
          color: null,
          polarity: 'good',
          span: 1,
          display_mode: 'frequency',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
        [{ name: 'Wakings', unit: null }],
      );
      api.saveEvent({
        tile_id: t.id,
        occurred_at: new Date(Date.now() - 3_600_000).toISOString(),
        ended_at: left ? new Date(Date.now() + left).toISOString() : null,
      });
      id = t.id;
    });
    goTo(`#/t/${id}`);
    await user.click(await screen.findByRole('button', { name: /Stop/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /Wakings/ })).toBeRequired();
  });
});
