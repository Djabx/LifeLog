import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { goTo, loadApp } from '../../test/app.svelte';
import { FakeServer } from '../../test/server';
import type { Api } from '../../lib/db/api';
import type { TrackerInput } from '../../lib/types';
import { events } from '../../test/db';

const base: TrackerInput = {
  name: 'Water',
  icon: '💧',
  color: null,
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
  vi.stubGlobal('confirm', () => true);
});

/** A fold's header (the display picker also has buttons named after the folds: its greyed-out choices). */
const fold = (title: string) =>
  screen.getAllByRole('button', { name: new RegExp(`^${title}`) }).find((b) => b.hasAttribute('aria-expanded'))!;

async function edit(arrange: (api: Api) => { id: string }) {
  let id = '';
  const m = await loadApp('#/', (api) => void (id = arrange(api).id));
  goTo(`#/t/${id}/edit`);
  await screen.findByRole('heading', { name: 'Edit tracker' });
  return { ...m, id };
}

describe('tracker form', () => {
  it('opens the setting a greyed-out display choice needs', async () => {
    const user = userEvent.setup();
    await edit((api) => api.saveTracker(base, []));
    await user.click(fold('Display'));
    const picker = screen.getByRole('radiogroup', { name: 'Big on the tile' });
    // Nothing planned can be added from the form: the choice only says where.
    expect(within(picker).getByRole('button', { name: /Plan one from ▾/ })).toBeDisabled();
    await user.click(within(picker).getByRole('button', { name: /Needs a measure/ }));
    expect(fold('Measures')).toHaveAttribute('aria-expanded', 'true');
    await user.click(fold('Display'));
    await user.click(within(picker).getByRole('button', { name: /For a tracker over a period/ }));
    expect(fold('Type')).toHaveAttribute('aria-expanded', 'true');
  });

  it('switches the +1 button off for the home tile, and back on', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => api.saveTracker(base, []));
    await user.click(fold('Display'));
    await user.click(screen.getByRole('checkbox', { name: /Hide the \+1 button on the tile/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers[0].hide_log).toBe(1));
    goTo(`#/t/${m.id}/edit`);
    await screen.findByRole('heading', { name: 'Edit tracker' });
    await user.click(fold('Display'));
    const box = screen.getByRole('checkbox', { name: /Hide the \+1 button on the tile/ });
    expect(box).toBeChecked();
    await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers[0].hide_log).toBeNull());
  });

  it('creates a tracker from scratch', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/new');
    await screen.findByRole('heading', { name: 'New tracker' });
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Push-ups');
    await user.type(screen.getByRole('combobox', { name: /Tags/ }), ' Sport ');
    await user.click(screen.getByRole('checkbox', { name: /Pin on the home screen/ }));
    const icon = screen.getByRole('textbox', { name: 'Icon' });
    await user.clear(icon);
    await user.type(icon, '💪');
    await user.click(screen.getByRole('button', { name: '#e5484d' }));

    await user.click(fold('Type'));
    await user.click(screen.getByRole('button', { name: 'Neutral' }));
    await user.click(screen.getByRole('button', { name: 'Bad' }));
    await user.click(screen.getByRole('button', { name: 'Good' }));

    await user.click(fold('Measures'));
    await user.click(screen.getByRole('button', { name: /Add a measure/ }));
    await user.type(screen.getByRole('textbox', { name: 'Measure name' }), 'Reps');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Unit' }), '{rep}');
    await user.click(screen.getByRole('button', { name: /Add a measure/ }));
    await user.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);

    await user.click(fold('Goal'));
    await user.click(screen.getByRole('button', { name: 'At least' }));
    const goal = screen.getByRole('spinbutton', { name: 'Goal' });
    await user.clear(goal);
    await user.type(goal, '5');
    await user.selectOptions(screen.getByDisplayValue('week'), 'day');
    expect(fold('Goal')).toHaveTextContent('at least 5 times a day');

    await user.click(fold('Display'));
    await user.click(screen.getByRole('button', { name: /Wide/ }));
    await user.click(screen.getByRole('button', { name: /Auto/, pressed: false }));

    await user.click(fold('Trophies'));
    await user.click(screen.getByRole('button', { name: 'Off' }));
    expect(fold('Trophies')).toHaveTextContent('Off');

    await user.click(fold('External data'));
    expect(screen.getByText(/Save the tracker first, then come back here to link a source/)).toBeInTheDocument();
    await user.click(fold('Webhook'));
    expect(screen.getByText(/Save the tracker first, then come back here to create a webhook/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.router.route.name).toBe('tracker'));
    const [tr] = m.app.trackers;
    expect(tr).toMatchObject({
      name: 'Push-ups',
      icon: '💪',
      color: '#e5484d',
      polarity: 'good',
      goal_kind: 'min',
      goal_count: 5,
      goal_period: 'day',
      achievements: 0,
      tile: null,
      grp: 'Sport',
      pinned: 1,
    });
    expect(m.app.fields.map((f) => [f.name, f.unit])).toEqual([['Reps', '{rep}']]);
  });

  it('starts from an example, and switches examples', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/new/sleep');
    await screen.findByRole('heading', { name: 'New tracker' });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Sleep');
    await user.click(fold('Goal'));
    expect(screen.getByRole('spinbutton', { name: 'Goal' })).toHaveValue(7);
    expect(fold('Goal')).toHaveTextContent('at least 7 h a day');

    await user.click(screen.getByRole('link', { name: /Blood pressure/ }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Blood pressure'));
    await user.click(screen.getByRole('link', { name: /Blank/ }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(''));
    expect(m.router.route).toEqual({ name: 'new', template: undefined });
  });

  it('saves a period tracker with a goal in hours', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/new/fasting');
    await screen.findByRole('heading', { name: 'New tracker' });
    await user.click(fold('Goal'));
    await user.click(screen.getByRole('button', { name: 'At most' }));
    const goal = screen.getByRole('spinbutton', { name: 'Goal' });
    await user.clear(goal);
    await user.type(goal, '16');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers).toHaveLength(1));
    expect(m.app.trackers[0]).toMatchObject({ span: 1, goal_kind: 'max', goal_count: 960 });
  });

  it('picks a measure for the tile, as a total per period', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => {
      const t = api.saveTracker({ ...base }, [{ name: 'Glasses', unit: null }]);
      const [f] = api.listFields(t.id);
      api.saveEvent({ tracker_id: t.id, measures: { [f.id]: 2 } });
      return t;
    });
    await user.click(fold('Display'));
    await user.click(screen.getByRole('radio', { name: /^Glasses/ }));
    await user.click(screen.getByRole('button', { name: 'The total' }));
    await user.selectOptions(screen.getByRole('combobox', { name: /per/ }), 'month');
    await user.click(screen.getByRole('button', { name: 'The last one' }));
    await user.click(screen.getByRole('button', { name: 'The total' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers[0].display).toMatch(/^measure:.*sum/));
  });

  it('archives, unarchives and deletes a tracker', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(screen.getByRole('button', { name: /Archive/ }));
    await waitFor(() => expect(m.app.archived).toHaveLength(1));
    goTo(`#/t/${m.id}/edit`);
    await user.click(await screen.findByRole('button', { name: /Unarchive/ }));
    await waitFor(() => expect(m.app.archived).toHaveLength(0));

    goTo(`#/t/${m.id}/edit`);
    await user.click(await screen.findByRole('button', { name: /Move to trash/ }));
    await waitFor(() => expect(m.app.deleted).toHaveLength(1));
    expect(m.router.route.name).toBe('dashboard');
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.trackers).toHaveLength(1));
  });

  it('keeps a tracker when the deletion is not confirmed', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('confirm', () => false);
    const m = await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(screen.getByRole('button', { name: /Move to trash/ }));
    expect(m.app.deleted).toHaveLength(0);
  });

  it('edits an existing tracker and goes back', async () => {
    const user = userEvent.setup();
    const m = await edit((api) =>
      api.saveTracker({ ...base, goal_kind: 'max', goal_count: 2, goal_period: 'day' }, [
        { name: 'Volume', unit: 'mL' },
      ]),
    );
    expect(fold('Measures')).toHaveTextContent('Volume');
    await user.click(fold('Name and look'));
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Tea');
    await user.click(fold('Measures'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Unit' }), '__other__');
    await user.type(screen.getByRole('textbox', { name: 'Other…' }), 'cups');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers[0].name).toBe('Tea'));
    expect(m.app.fields[0].unit).toBe('cups');
  });

  it('shows a save error', async () => {
    const user = userEvent.setup();
    const m = await loadApp('#/new');
    await screen.findByRole('heading', { name: 'New tracker' });
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'X');
    const write = vi.spyOn(m.db, 'write').mockRejectedValueOnce(new Error('disk full'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    write.mockRestore();
  });

  it('opens the emoji list and takes a pick', async () => {
    const user = userEvent.setup();
    await loadApp('#/new');
    await screen.findByRole('heading', { name: 'New tracker' });
    await user.click(screen.getByRole('button', { name: 'Choose…' }));
    const picker = document.querySelector('emoji-picker')!;
    expect(picker).not.toBeNull();
    await fireEvent(picker, new CustomEvent('emoji-click', { detail: { unicode: '🦄' } }));
    expect(screen.getByRole('textbox', { name: 'Icon' })).toHaveValue('🦄');
    expect(document.querySelector('emoji-picker')).toBeNull();
  });

  it('imports an .ics file into the tracker', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => api.saveTracker({ ...base, name: 'Shows' }, []));
    await user.click(fold('External data'));
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const ics = [
      'BEGIN:VCALENDAR',
      'X-WR-CALNAME:Gigs',
      'BEGIN:VEVENT',
      'UID:1',
      `DTSTART:${soon}`,
      'SUMMARY:Big show',
      'LOCATION:Arena',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:2',
      'DTSTART:20200101T200000Z',
      'SUMMARY:Old show',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const input = document.querySelector<HTMLInputElement>('.cal input[type=file]')!;
    await user.upload(input, new File([ics], 'gigs.ics', { type: 'text/calendar' }));
    expect(await screen.findByText(/Calendar “Gigs” found/)).toBeInTheDocument();
    expect(screen.getByText('2 events: 1 upcoming, 1 past.')).toBeInTheDocument();
    expect(screen.getByText('Big show')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Only if the title contains…' }), 'big');
    expect(screen.getByText('1 events: 1 upcoming, 0 past.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect(await screen.findByText('1 added, 0 updated, 0 cancelled')).toBeInTheDocument();
  });

  it('refuses an empty .ics file', async () => {
    const user = userEvent.setup();
    await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(fold('External data'));
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    const input = document.querySelector<HTMLInputElement>('.cal input[type=file]')!;
    await user.upload(input, new File(['BEGIN:VCALENDAR\r\nEND:VCALENDAR'], 'empty.ics'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No calendar found on this account.');
  });

  it('imports a calendar file picked but not imported when saving', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(fold('External data'));
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:9',
      'DTSTART:20250101T200000Z',
      'SUMMARY:Gig',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await user.upload(document.querySelector<HTMLInputElement>('.cal input[type=file]')!, new File([ics], 'cal.ics'));
    await screen.findByText(/found/);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    expect(fold('External data')).toHaveTextContent('cal');
  });

  it('shows Apple Health as a source button, with the last import', async () => {
    const user = userEvent.setup();
    await edit((api) => {
      const t = api.saveTracker({ ...base, name: 'Tension' }, []);
      api.importHealth(t.id, [
        {
          id: 'e1',
          key: 'bp',
          uid: 'u1',
          start: '2026-12-02T07:00:00.000Z',
          end: null,
          tz_offset: 60,
          measures: null,
          note: null,
          hash: 'h',
        },
      ]);
      return t;
    });
    expect(fold('External data')).toHaveTextContent('Apple Health');
    await user.click(fold('External data'));
    const health = screen.getByRole('button', { name: '❤️ Apple Health' });
    expect(health).toHaveClass('on');
    expect(screen.getByRole('button', { name: '📆 Calendar' })).not.toHaveClass('on');
    await user.click(health);
    expect(screen.getByText(/1 entries, last one arrived on/)).toBeVisible();
  });

  it('gives every source the same header and the same way to its settings', async () => {
    const user = userEvent.setup();
    await edit((api) => {
      const t = api.saveTracker({ ...base, name: 'Tension' }, []);
      api.importHealth(t.id, [
        {
          id: 'e1',
          key: 'bp',
          uid: 'u1',
          start: '2026-12-02T07:00:00.000Z',
          end: null,
          tz_offset: 60,
          measures: null,
          note: null,
          hash: 'h',
        },
      ]);
      return t;
    });
    await user.click(fold('External data'));
    for (const n of ['📆 Calendar', '🧑‍💻 Commits', '❤️ Apple Health']) {
      await user.click(screen.getByRole('button', { name: n }));
      expect(screen.getAllByRole('button', { name: /Source settings/ }).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText('Nothing has arrived from this source yet.').length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /Source settings/ })[0]);
    expect(location.hash).toBe('#/settings?fold=accounts');
  });

  it('counts what calendars and forges brought like any other source', async () => {
    const user = userEvent.setup();
    await edit((api) => {
      const t = api.saveTracker({ ...base, name: 'Shows' }, []);
      api.importCalendar(t.id, 'Spectacles', [
        { id: 'a', uid: 'a', start: '2026-01-01T10:00:00Z', end: null, tz_offset: 0, note: '', cancelled: false },
      ]);
      return t;
    });
    await user.click(fold('External data'));
    const cal = screen.getByRole('button', { name: '📆 Calendar' });
    expect(cal).toHaveClass('on');
    await user.click(cal);
    expect(screen.getByText(/1 entries, last one arrived on/)).toBeVisible();
  });

  it('has Strava and Lichess buttons, each explaining where its data comes from', async () => {
    const user = userEvent.setup();
    await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(fold('External data'));
    for (const n of ['🚴 Strava', '♟️ Lichess']) expect(screen.getByRole('button', { name: n })).not.toHaveClass('on');
    await user.click(screen.getByRole('button', { name: '🚴 Strava' }));
    expect(screen.getByText(/Strava activities arrive from an export/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '♟️ Lichess' }));
    expect(screen.getByText(/Lichess games and puzzles are read from/)).toBeVisible();
  });

  it('greys the source buttons nothing feeds, and Manual is the only one on', async () => {
    const user = userEvent.setup();
    await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(fold('External data'));
    expect(screen.getByRole('button', { name: '✍️ Manual' })).toHaveAttribute('aria-pressed', 'true');
    for (const n of ['📆 Calendar', '🧑‍💻 Commits', '❤️ Apple Health'])
      expect(screen.getByRole('button', { name: n })).not.toHaveClass('on');
  });

  it('says that linking a calendar needs a server', async () => {
    const user = userEvent.setup();
    await edit((api) => api.saveTracker({ ...base }, []));
    await user.click(fold('External data'));
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    await user.click(screen.getByRole('button', { name: '🔗 Public link' }));
    expect(screen.getByText(/Automatic sync goes through your LifeLog server/)).toBeInTheDocument();
    within(document.body);
  });
});

describe("tracker's own trash", () => {
  it('restores, erases and empties the deleted events of one tracker', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => {
      const tr = api.saveTracker({ ...base }, []);
      for (const note of ['first', 'second', 'third']) api.deleteEvent(api.saveEvent({ tracker_id: tr.id, note }).id);
      const other = api.saveTracker({ ...base, name: 'Other' }, []);
      api.deleteEvent(api.saveEvent({ tracker_id: other.id, note: 'not mine' }).id);
      return tr;
    });
    await user.click(fold('Trash'));
    expect(fold('Trash')).toHaveTextContent('3 item(s)');
    expect(screen.queryByText('not mine')).not.toBeInTheDocument();
    const row = (note: string) => screen.getByText(note).closest('li')!;
    await user.click(within(row('first')).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Event restored')).toBeInTheDocument();
    await user.click(within(row('second')).getByRole('button', { name: 'Delete for good' }));
    expect(await screen.findByText('Event erased for good')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Empty trash/ }));
    expect(await screen.findByText('Trash emptied')).toBeInTheDocument();
    await waitFor(() => expect(m.app.deletedEvents.map((e) => e.note)).toEqual(['not mine']));
    expect(screen.queryByRole('button', { name: /^Trash/ })).not.toBeInTheDocument();
  });

  it('keeps the trash when emptying is not confirmed', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('confirm', () => false);
    const m = await edit((api) => {
      const tr = api.saveTracker({ ...base }, []);
      api.deleteEvent(api.saveEvent({ tracker_id: tr.id }).id);
      return tr;
    });
    await user.click(fold('Trash'));
    await user.click(screen.getByRole('button', { name: /Empty trash/ }));
    expect(m.app.deletedEvents).toHaveLength(1);
  });

  it('takes several kinds of external data together, and drops the +1 once something is linked', async () => {
    const user = userEvent.setup();
    const m = await edit((api) => api.saveTracker({ ...base, name: 'Shows' }, []));
    await user.click(fold('External data'));
    await user.click(screen.getByRole('button', { name: '🧑‍💻 Commits' }));
    expect(screen.getByText(/Commits go through the server/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '📆 Calendar' }));
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:9',
      'DTSTART:20250101T200000Z',
      'SUMMARY:Gig',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    await user.upload(document.querySelector<HTMLInputElement>('.cal input[type=file]')!, new File([ics], 'cal.ics'));
    await user.click(await screen.findByRole('button', { name: 'Import' }));
    expect(await screen.findByText(/Typing by hand turned off/)).toBeInTheDocument();
    await waitFor(() => expect(m.app.trackers[0].manual).toBe(0));
    // Nothing is locked: the calendar is on, and Manual can be turned back on.
    expect(screen.getByRole('button', { name: '📆 Calendar' })).toHaveClass('on');
    const manual = screen.getByRole('button', { name: '✍️ Manual' });
    expect(manual).toHaveAttribute('aria-pressed', 'false');
    await user.click(manual);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.app.trackers[0].manual).toBeNull());
  });

  it('hides the +1 of a tracker fed from outside, on its tile and its page', async () => {
    let id = '';
    const m = await loadApp('#/', (api) => {
      id = api.saveTracker({ ...base, name: 'Commits' }, []).id;
      api.setManual(id, false);
    });
    expect(await screen.findByText('Commits')).toBeInTheDocument();
    // Nothing to press on the tile: no +1 and no menu.
    expect(screen.queryByRole('button', { name: '+1 Commits' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More options for Commits' })).not.toBeInTheDocument();
    goTo(`#/t/${id}`);
    await screen.findByRole('button', { name: 'Edit' });
    expect(screen.queryByRole('button', { name: '+1' })).not.toBeInTheDocument();
    expect(m.app.trackers[0].manual).toBe(0);
  });
});
