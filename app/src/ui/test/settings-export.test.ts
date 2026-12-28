import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import * as attach from '../../lib/attach';
import * as dl from '../../lib/io/download';

afterEach(() => vi.restoreAllMocks());

describe('export from Settings', () => {
  it('says how far the archive is while it reads the attached files', async () => {
    const user = userEvent.setup();
    const saved = vi.spyOn(dl, 'download').mockImplementation(() => {});
    let release = () => {};
    vi.spyOn(attach, 'fileBytes').mockImplementation(
      () => new Promise((done) => (release = () => done(new Uint8Array([1])))),
    );
    await loadApp('#/settings', async (api) => {
      const tile = api.saveTile(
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
        [],
      );
      const event = api.saveEvent({ tile_id: tile.id });
      await api.addAttachment(event.id, { name: 'a.gpx', mime: 'application/gpx+xml', bytes: new Uint8Array([1]) });
    });
    await user.click(await screen.findByRole('button', { name: 'Full archive (.zip)' }));
    expect(await screen.findByText(/Attached files: 0 of 1/)).toBeInTheDocument();
    expect(saved).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText(/Preparing the export/)).not.toBeInTheDocument());
  });
});
