import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tagsOf } from '../../lib/domain/tags';
import { loadApp } from '../../test/app.svelte';

const base = {
  icon: null,
  color: null,
  polarity: 'good' as const,
  display_mode: 'frequency' as const,
  goal_kind: null,
  goal_count: null,
  goal_period: null,
};

describe('tags in Settings', () => {
  it('lists, renames and deletes tags', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/settings', (api) => {
      void api.saveTracker({ ...base, name: 'Run', tagList: ['Sport', 'Health'] }, []);
      void api.saveTracker({ ...base, name: 'Bike', tagList: ['Sport'] }, []);
    });
    await user.click(await screen.findByRole('button', { name: /Tags/ }));
    expect(await screen.findByText('Sport')).toBeInTheDocument();
    const row = (name: string) => screen.getByText(name).closest('li')!;
    expect(within(row('Sport')).getByText('2 tracker(s)')).toBeInTheDocument();
    await user.click(within(row('Sport')).getByRole('button', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Rename' });
    await user.clear(input);
    await user.type(input, 'Training');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(tagsOf(m.app.trackers.find((t) => t.name === 'Bike')!)).toEqual(['Training']));
    // Cancelling a rename changes nothing.
    await user.click(within(row('Health')).getByRole('button', { name: 'Rename' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Health')).toBeInTheDocument();
    // Delete asks first.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await user.click(within(row('Health')).getByRole('button', { name: 'Delete' }));
    expect(m.app.trackers.find((t) => t.name === 'Run')!.tags).toContain('Health');
    await user.click(within(row('Health')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(tagsOf(m.app.trackers.find((t) => t.name === 'Run')!)).toEqual(['Training']));
    confirm.mockRestore();
  });

  it('says so when there are no tags', async () => {
    const user = userEvent.setup();
    await loadApp('#/settings');
    await user.click(await screen.findByRole('button', { name: /Tags/ }));
    expect(await screen.findByText(/No tags yet/)).toBeInTheDocument();
  });
});
