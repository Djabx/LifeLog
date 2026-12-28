import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { loadApp } from '../../test/app.svelte';
import { addImported } from '../../test/imported';
import { FakeServer } from '../../test/server';
import type { Api } from '../../lib/db/api';
import type { TileInput } from '../../lib/types';
import { events } from '../../test/db';

const base: TileInput = {
  name: 'Run',
  icon: '🏃',
  color: '#46a758',
  polarity: 'good',
  display_mode: 'frequency',
  goal_kind: 'min',
  goal_count: 3,
  goal_period: 'week',
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

beforeEach(() => {
  const server = new FakeServer();
  server.health = null;
  server.install();
  vi.stubGlobal('confirm', () => true);
});

afterEach(() => vi.useRealTimers());

/** A run tile with two measures and a few weeks of history, plus one planned run. */
function runs(api: Api) {
  const t = api.saveTile({ ...base }, [
    { name: 'Distance', unit: 'km' },
    { name: 'Time', unit: 'min' },
  ]);
  const [dist, time] = api.listFields(t.id);
  for (let i = 0; i < 14; i++) {
    api.saveEvent({
      tile_id: t.id,
      occurred_at: ago(i * 2 * DAY + HOUR),
      measures: { [dist.id]: 5 + i, [time.id]: 30 + i },
      note: i === 0 ? 'park' : null,
    });
  }
  api.saveEvent({ tile_id: t.id, occurred_at: new Date(Date.now() + 2 * DAY).toISOString(), note: 'race' });
  return t;
}

async function open(arrange: (api: Api) => { id: string }) {
  let id = '';
  const m = await loadApp('#/', (api) => void (id = arrange(api).id));
  const { goTo } = await import('../../test/app.svelte');
  goTo(`#/t/${id}`);
  await screen.findByRole('button', { name: 'Edit' });
  return { ...m, id };
}

describe('tile page', () => {
  it('shows the journal: upcoming, then recent events', async () => {
    const user = userEvent.setup();
    await open(runs);
    expect(screen.getByRole('heading', { name: 'Upcoming' })).toBeInTheDocument();
    expect(screen.getByText('race')).toBeInTheDocument();
    expect(screen.getByText('park')).toBeInTheDocument();
    expect(screen.getAllByText(/Distance 5 km · Time 30 min/)).toHaveLength(1);
    // Ten events, then more.
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('marks every entry with its source, hand-typed ones too', async () => {
    await open((api) => {
      const t = api.saveTile({ ...base }, []);
      api.saveEvent({ tile_id: t.id, occurred_at: ago(HOUR), note: 'typed' });
      addImported(api, t.id, { health: 'bp', uid: 'u1', h: 'h' }, ago(2 * HOUR));
      return t;
    });
    expect(screen.getAllByRole('img', { name: 'Typed by hand' })).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'Apple Health' })).toHaveTextContent('❤️');
  });

  it('edits and deletes an event, and restores it', async () => {
    const user = userEvent.setup();
    const m = await open(runs);
    await user.click(screen.getByText('park').closest('button')!);
    await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Event');
    const note = within(dialog).getByRole('textbox', { name: 'Note' });
    await user.clear(note);
    await user.type(note, 'forest');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    // Back on the reading page, up to date.
    await waitFor(() => expect(document.querySelector('.note')).toHaveTextContent('forest'));

    await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.app.deletedEvents).toHaveLength(1));
    // Nothing left to read: the journal comes back.
    await waitFor(() => expect(document.querySelector('.read')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(m.app.deletedEvents).toHaveLength(0));
  });

  it('keeps the +1 button on the tile page when it is hidden on the home tile', async () => {
    await open((api) => api.saveTile({ ...base, hide_log: 1 }, []));
    expect(screen.getByRole('button', { name: '+1' })).toBeInTheDocument();
  });

  it('logs from the hero, and plans', async () => {
    const user = userEvent.setup();
    const m = await open((api) => api.saveTile({ ...base, goal_kind: null, goal_count: null, goal_period: null }, []));
    expect(screen.getByText('Nothing yet. Tap +1 when it happens.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '+1' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect(await events()).toHaveLength(0));

    await user.click(screen.getByRole('button', { name: '📅 Plan' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Plan' }));
    await waitFor(async () => expect(await events()).toHaveLength(1));
  });

  it('opens the entry dialog from the hero for a tile with measures', async () => {
    const user = userEvent.setup();
    await open(runs);
    await user.click(screen.getByRole('button', { name: '+1' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows the statistics, charts and measures', async () => {
    const user = userEvent.setup();
    await open(runs);
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByText('At least 3 per week')).toBeInTheDocument();
    expect(screen.getByText('In this range')).toBeInTheDocument();
    // A duration reads as in the journal, without its unit in the title of the row.
    const cells = (name: string) =>
      [...screen.getByRole('rowheader', { name }).closest('tr')!.cells].slice(1).map((c) => c.textContent);
    expect(cells('Time')).toEqual(['37 min', '30 min – 43 min', '8 h 31']);
    expect(cells('Distance (km)')).toEqual(['11.5', '5 – 18', '161']);

    // A measure that adds up as bars of totals; all of them as one chart each.
    const show = screen.getByRole('group', { name: 'Show' });
    await user.click(within(show).getByRole('button', { name: 'Distance' }));
    expect(screen.getByText('161 km over the range')).toBeInTheDocument();
    expect(screen.queryByText('Average per week')).not.toBeInTheDocument();
    // Above the bars, a duration is in hours; its title has it in full.
    await user.click(within(show).getByRole('button', { name: 'Time' }));
    expect(screen.getByText('8 h 31 over the range')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'year' }));
    const totals = [...document.querySelectorAll('.chart .col')].filter((c) =>
      c.querySelector('.n')!.textContent.trim(),
    );
    expect(totals.at(-1)!.getAttribute('title')).toMatch(/^\d{4} : .*(h|min)/);
    await user.click(screen.getByRole('button', { name: 'week' }));
    await user.click(within(show).getByRole('button', { name: 'All measures' }));
    expect(screen.getByRole('heading', { name: 'Distance 161 km' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Time 8 h 31' })).toBeInTheDocument();
    expect(screen.queryByText('Average per week')).not.toBeInTheDocument();
    await user.click(within(show).getByRole('button', { name: 'Count' }));

    for (const p of ['month', 'year', 'week', 'day']) await user.click(screen.getByRole('button', { name: p }));

    // Back in time and forth (14 days shown, 4 weeks of runs).
    const older = screen.getByRole('button', { name: 'Previous period' });
    expect(older).toBeEnabled();
    await user.click(older);
    await user.click(screen.getByRole('button', { name: 'Today' }));
    await user.click(older);
    await user.click(screen.getByRole('button', { name: 'Next period' }));

    // The race planned in 2 days shows ahead of today, as an outlined part.
    expect(screen.getByText(/· 1 planned$/)).toBeInTheDocument();
    expect(screen.getByTitle(/· 1 planned$/)).toHaveTextContent('+1');
    expect(screen.getByRole('button', { name: 'Next period' })).toBeDisabled();
  });

  /** The value of a figure of the statistics tab. */
  const figure = (label: string) =>
    screen.getByText(label, { selector: '.stat .label' }).nextElementSibling!.textContent;

  it('sets the figures by the period and the measure picked above them', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile(
        { ...base, name: 'Alcohol', polarity: 'bad', goal_kind: null, goal_count: null, goal_period: null },
        [
          { name: 'Glasses', unit: null },
          { name: 'Weight', unit: 'kg' },
        ],
      );
      const [glasses, weight] = api.listFields(t.id);
      const log = (at: number, g: number, w: number) =>
        api.saveEvent({ tile_id: t.id, occurred_at: ago(at), measures: { [glasses.id]: g, [weight.id]: w } });
      log(1000, 2, 70);
      log(1000, 3, 71);
      log(DAY + 1000, 6, 74);
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    await user.click(screen.getByRole('button', { name: 'day' }));
    expect(['Total', 'Today', 'Yesterday', 'Average day', 'Most in a day'].map(figure)).toEqual([
      '3',
      '2',
      '1',
      '1',
      '2',
    ]);

    const show = screen.getByRole('group', { name: 'Show' });
    await user.click(within(show).getByRole('button', { name: 'Glasses' }));
    expect(['Total', 'Today', 'Yesterday', 'Average day', 'Most in a day'].map(figure)).toEqual([
      '11',
      '5',
      '6',
      '6',
      '6',
    ]);
    // The bars are the glasses of each day.
    expect(screen.getByText('11 over the range')).toBeInTheDocument();
    expect([...document.querySelectorAll('.chart .n')].map((n) => n.textContent.trim()).slice(-2)).toEqual(['6', '5']);
    // The runs of days do not depend on the measure.
    expect(figure('Current streak')).toBe('2 d');

    // A weight does not add up: averages, and no total.
    await user.click(within(show).getByRole('button', { name: 'Weight' }));
    expect(['Today', 'Yesterday', 'Average', 'Min / max'].map(figure)).toEqual([
      '70.5 kg',
      '74 kg',
      '71.67 kg',
      '70 – 74',
    ]);
    expect(screen.queryByText('Total', { selector: '.label' })).not.toBeInTheDocument();
    expect(screen.getByText(/does not add up/)).toBeInTheDocument();
    expect(screen.getByText('Average per day')).toBeInTheDocument();

    await user.click(within(show).getByRole('button', { name: 'All measures' }));
    // The glasses as bars, the weight as a curve.
    expect(screen.getByRole('heading', { name: 'Glasses 11' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Weight (kg)' })).toBeInTheDocument();
    expect(screen.getByText('Average per day')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'year' }));
    expect(figure('Total')).toBe('3');
    expect(screen.getByText('Last year')).toBeInTheDocument();
  });

  const above = () => [...document.querySelectorAll('.chart .n')].map((n) => n.textContent.trim()).filter(Boolean);

  it('writes totals above the bars in little room, planned ones included', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile({ ...base, name: 'Gym', goal_kind: null, goal_count: null, goal_period: null }, [
        { name: 'Plank', unit: 's' },
        { name: 'Row', unit: 'min' },
        { name: 'Steps', unit: '{steps}' },
        { name: 'Balance', unit: null },
      ]);
      const [plank, row, steps, balance] = api.listFields(t.id);
      const log = (at: number, m: number[]) =>
        api.saveEvent({
          tile_id: t.id,
          occurred_at: ago(at),
          measures: { [plank.id]: m[0], [row.id]: m[1], [steps.id]: m[2], [balance.id]: m[3] },
        });
      log(1000, [180, 30, 12_345, -2]);
      log(-2 * DAY, [90, 90, 8000, 1]);
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    await user.click(screen.getByRole('button', { name: 'day' }));
    const show = within(screen.getByRole('group', { name: 'Show' }));
    // Never seconds; one unit for the whole chart, said under it.
    await user.click(show.getByRole('button', { name: 'Plank' }));
    expect(above()).toEqual(['3', '+1.5']);
    expect(screen.getByText('Minutes per day')).toBeInTheDocument();
    await user.click(show.getByRole('button', { name: 'Row' }));
    expect(above()).toEqual(['0.5', '+1.5']);
    expect(screen.getByText('Hours per day')).toBeInTheDocument();
    expect(screen.getByText('30 min over the range · 1 h 30 planned')).toBeInTheDocument();
    await user.click(show.getByRole('button', { name: 'Steps' }));
    expect(above()).toEqual(['12k', '+8,000']);
    // Values below zero have no bar: a curve.
    await user.click(show.getByRole('button', { name: 'Balance' }));
    expect(above()).toEqual([]);
    expect(screen.getByText('Average per day')).toBeInTheDocument();
  });

  it('keeps a curve readable with few values', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile({ ...base, name: 'Health', goal_kind: null, goal_count: null, goal_period: null }, [
        { name: 'Weight', unit: 'kg' },
      ]);
      const [kg] = api.listFields(t.id);
      const log = (at: number, v: number) =>
        api.saveEvent({ tile_id: t.id, occurred_at: ago(at), measures: { [kg.id]: v } });
      log(1000, 72);
      log(1000, 73);
      log(5 * DAY + 1000, 74);
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    await user.click(screen.getByRole('button', { name: 'day' }));
    await user.click(screen.getByRole('button', { name: 'Weight' }));
    // The values are written, a dashed line spans the empty days, a bar shows the spread of a day.
    expect([...document.querySelectorAll('svg .value')].map((v) => v.textContent)).toEqual(['72.5', '74']);
    expect(document.querySelectorAll('svg .curve.gap')).toHaveLength(1);
    expect(document.querySelectorAll('svg .spread')).toHaveLength(1);
    // A total of weights means nothing.
    expect(screen.getByRole('rowheader', { name: 'Weight (kg)' }).closest('tr')!.cells[3]).toHaveTextContent('–');
  });

  it('opens the statistics on the measure the tile shows', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = runs(api);
      const [dist] = api.listFields(t.id);
      api.saveTile({ ...base, id: t.id, goal_kind: null, goal_count: null, goal_period: null }, api.listFields(t.id));
      api.setDisplay(t.id, `measure:${dist.id}:sum:month`);
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByRole('button', { name: 'Distance' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'month' })).toHaveAttribute('aria-pressed', 'true');
    expect(figure('Total')).toBe('161 km');
  });

  it('keeps the chart and the length of the journal when the tab changes', async () => {
    const user = userEvent.setup();
    await open(runs);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    await user.click(await screen.findByRole('button', { name: 'month' }));
    await user.click(screen.getByRole('button', { name: 'Distance' }));
    await user.click(screen.getByRole('button', { name: 'Log' }));
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByRole('button', { name: 'month' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Distance' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the calendar and opens a month for the details of a day', async () => {
    const user = userEvent.setup();
    const m = await open((api) => {
      const t = runs(api);
      api.saveEvent({ tile_id: t.id, occurred_at: ago(70 * DAY), note: 'old' });
      api.saveEvent({ tile_id: t.id, occurred_at: ago(400 * DAY), note: 'last year' });
      api.saveEvent({ tile_id: t.id, occurred_at: ago(-70 * DAY), note: 'far' });
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByText(/^1 square = 1 day/)).toBeInTheDocument();

    // The chart pages on to the far planned run, beyond the weeks it leads with.
    const chartNext = screen.getByRole('button', { name: 'Next period' });
    await user.click(chartNext);
    expect(screen.getByText('0 times in this range · 1 planned')).toBeInTheDocument();
    expect(chartNext).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Today' }));

    // Back a page to last year's runs, and forth.
    const later = screen.getByRole('button', { name: 'Later' });
    const range = screen.getByText(/ – /, { selector: 'strong' }).textContent;
    await user.click(screen.getByRole('button', { name: 'Earlier' }));
    expect(screen.getByText(/ – /, { selector: 'strong' }).textContent).not.toBe(range);
    await user.click(screen.getByRole('button', { name: 'Earlier' }));
    expect(screen.getByRole('button', { name: 'Earlier' })).toBeDisabled();
    await user.click(later);
    await user.click(later);
    expect(screen.getByText(/ – /, { selector: 'strong' }).textContent).toBe(range);

    // Planned events beyond the weeks shown: on to them, then back.
    const far = (await events()).find((e) => e.note === 'far')!;
    await user.click(later);
    expect(
      screen.getByRole('button', { name: new RegExp(`${new Date(far.occurred_at).getFullYear()} · Planned$`) }),
    ).toBeInTheDocument();
    expect(later).toBeDisabled();
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Earlier' }));
    expect(screen.getByText(/ – /, { selector: 'strong' }).textContent).toBe(range);
    expect(screen.getByText('Planned')).toBeInTheDocument();
    // Its colours follow the measure picked for the chart; all measures keep the count.
    const show = screen.getByRole('group', { name: 'Show' });
    await user.click(within(show).getByRole('button', { name: 'Distance' }));
    expect(screen.getByText(/Colour by: Distance \(km\) per day/)).toBeInTheDocument();
    expect(screen.getByText('Less')).toBeInTheDocument();
    await user.click(within(show).getByRole('button', { name: 'All measures' }));
    expect(screen.queryByText(/Colour by/)).not.toBeInTheDocument();

    // The planned race is shown ahead; tapping it opens its month with the day's events.
    const race = (await events()).find((e) => e.note === 'race')!;
    const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(
      new Date(race.occurred_at),
    );
    await user.click(screen.getByRole('button', { name: /· Planned$/ }));
    expect(screen.getByText(month)).toBeInTheDocument();
    const day = screen.getByText(/race/).closest('button')!;
    expect(within(day).getByText('planned')).toBeInTheDocument();
    await user.click(day);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    // Back to older months and forth; an empty day says so.
    // Later months hold the far planned run.
    const next = screen.getByRole('button', { name: 'Next month' });
    expect(next).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.queryByText(month)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByText(month)).toBeInTheDocument();
    const empty = screen
      .getAllByRole('button', { pressed: false })
      .find((b) => b.classList.contains('l0') && !b.classList.contains('planned'))!;
    await user.click(empty);
    expect(screen.getByText('Nothing that day.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '← Back to the overview' }));
    expect(screen.getByText(/^1 square = 1 day/)).toBeInTheDocument();
  });

  it('shows the record of a bad habit', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile(
        {
          ...base,
          name: 'Cigarette',
          polarity: 'bad',
          display_mode: 'abstinence',
          goal_kind: null,
          goal_count: null,
          goal_period: null,
        },
        [],
      );
      api.saveEvent({ tile_id: t.id, occurred_at: ago(40 * DAY) });
      api.saveEvent({ tile_id: t.id, occurred_at: ago(10 * DAY) });
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByText('Record')).toBeInTheDocument();
    // One cigarette a day at most: the calendar only says on which days.
    expect(screen.getByText('At least once')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Achievements' }));
    expect(screen.getByText('1 day without')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
  });

  it('runs a period from the hero and shows its statistics', async () => {
    const user = userEvent.setup();
    const m = await open((api) => {
      const t = api.saveTile({ ...base, name: 'Sleep', span: 1, goal_count: 420, goal_period: 'day' }, []);
      for (let i = 1; i <= 3; i++)
        api.saveEvent({ tile_id: t.id, occurred_at: ago(i * DAY), ended_at: ago(i * DAY - 7 * HOUR) });
      return t;
    });
    expect(screen.getByText(/average length 7 h/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '▶ Start' }));
    await waitFor(async () => expect((await events()).filter((e) => !e.ended_at)).toHaveLength(1));
    expect(await screen.findByText('running')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '⏹ Stop' }));
    await waitFor(async () => expect((await events()).filter((e) => !e.ended_at)).toHaveLength(0));

    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    expect(screen.getByText('Average length')).toBeInTheDocument();
    expect(screen.getByText('At least 7 h per day')).toBeInTheDocument();
    expect(screen.getByText('Shorter')).toBeInTheDocument();
    // Time spent per period; the total stays the number of periods.
    expect(['Periods', 'Yesterday', 'Most in a day'].map(figure)).toEqual(['4', '7 h', '7 h']);
  });

  it('names the time spent « Length », not « Count », beside the measures of a period tile', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile(
        { ...base, name: 'Sleep', span: 1, goal_kind: null, goal_count: null, goal_period: null },
        [{ name: 'Asleep', unit: 'min' }],
      );
      const [asleep] = api.listFields(t.id);
      api.saveEvent({
        tile_id: t.id,
        occurred_at: ago(DAY),
        ended_at: ago(DAY - 7 * HOUR),
        measures: { [asleep.id]: 390 },
      });
      return t;
    });
    await user.click(screen.getByRole('button', { name: 'Statistics' }));
    const show = screen.getByRole('group', { name: 'Show' });
    expect(within(show).queryByRole('button', { name: 'Count' })).not.toBeInTheDocument();
    expect(within(show).getByRole('button', { name: 'Length' })).toHaveAttribute('aria-pressed', 'true');
    expect(figure('Periods')).toBe('1');
    await user.click(within(show).getByRole('button', { name: 'Asleep' }));
    expect(figure('Total')).toBe('6 h 30');
  });

  it('edits a running period', async () => {
    const user = userEvent.setup();
    const m = await open((api) => {
      const t = api.saveTile(
        { ...base, name: 'Fast', span: 1, goal_kind: null, goal_count: null, goal_period: null },
        [],
      );
      api.saveEvent({ tile_id: t.id, occurred_at: ago(3 * HOUR), ended_at: null });
      return t;
    });
    await user.click(screen.getByText('running').closest('button')!);
    const dialog = await screen.findByRole('dialog');
    const running = within(dialog).getByRole('checkbox', { name: /Running, not over yet/ });
    expect(running).toBeChecked();
    await user.click(running);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await events())[0].ended_at).not.toBeNull());
  });

  it('stops a period with measures through the dialog', async () => {
    const user = userEvent.setup();
    const m = await open((api) => {
      const t = api.saveTile({ ...base, name: 'Work', span: 1, goal_kind: null, goal_count: null, goal_period: null }, [
        { name: 'Tasks', unit: null },
      ]);
      api.saveEvent({ tile_id: t.id, occurred_at: ago(3 * HOUR), ended_at: null });
      return t;
    });
    await user.click(screen.getByRole('button', { name: '⏹ Stop' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Tasks/ }), '2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await events())[0].ended_at).not.toBeNull());
  });

  it('rates a show with stars, optionally, and shows them in the journal', async () => {
    const user = userEvent.setup();
    await open((api) => {
      const t = api.saveTile({ ...base, goal_kind: null, goal_count: null, goal_period: null }, [
        { name: 'Rating', unit: '★' },
      ]);
      api.saveEvent({ tile_id: t.id, occurred_at: ago(2 * DAY), note: 'Hamlet' });
      return t;
    });
    // The +1 saves right away: a rating is never required.
    await user.click(screen.getByRole('button', { name: '+1' }));
    await waitFor(async () => expect(await events()).toHaveLength(2));
    await user.click(screen.getByText('Hamlet'));
    await user.click(await screen.findByRole('button', { name: 'Edit the event' }));
    const dialog = await screen.findByRole('dialog');
    const group = within(dialog).getByRole('radiogroup', { name: 'Rating' });
    await user.click(within(group).getByRole('radio', { name: '4 of 5 stars' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(JSON.stringify(await events())).toMatch(/:4[,}]/));
    expect((await screen.findAllByText('★★★★☆')).length).toBeGreaterThan(0);
  });

  it('goes back and to the form', async () => {
    const user = userEvent.setup();
    const m = await open(runs);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await waitFor(() => expect(m.router.route.name).toBe('edit'));
  });

  it('says 404 for an unknown tile', async () => {
    await loadApp('#/t/nope');
    expect(await screen.findByText('404')).toBeInTheDocument();
  });
});
