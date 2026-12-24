import { describe, expect, it } from 'vitest';
import { calendarEventId, calendarItems, parseIcs, readSource } from './ics';
import { importCalendar } from './import';
import { Store } from '@app/lib/db/store';
import { memorySql } from '@app/test/sqlite';

const SAMPLE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'X-WR-CALNAME:Nos spectacles',
  'X-WR-TIMEZONE:Europe/Paris',
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Paris',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:abc-1',
  'DTSTART;TZID=Europe/Paris:20261212T200000',
  'DTEND;TZID=Europe/Paris:20261212T224500',
  'SUMMARY:Le Roi Lion',
  'LOCATION:Théâtre Mogador\\, Paris',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:abc-2',
  'DTSTART;VALUE=DATE:20270414',
  'DTEND;VALUE=DATE:20270418',
  'SUMMARY:Festival de Bourges avec un titre trè',
  ' s long',
  'STATUS:CANCELLED',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:abc-3',
  'DTSTART:20260704T193000Z',
  'SUMMARY:Muse',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART:20260704T193000Z',
  'SUMMARY:No uid',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

describe('ics', () => {
  it('reads the events of a calendar, like the server', () => {
    const cal = parseIcs(SAMPLE, 'UTC');
    expect(cal.name).toBe('Nos spectacles');
    expect(cal.events).toHaveLength(3);
    const [a, b, c] = cal.events;
    expect(a).toMatchObject({
      uid: 'abc-1',
      start: '2026-12-12T19:00:00.000Z',
      end: '2026-12-12T21:45:00.000Z',
      tz_offset: 60,
      location: 'Théâtre Mogador, Paris',
    });
    expect(b).toMatchObject({
      all_day: true,
      cancelled: true,
      summary: 'Festival de Bourges avec un titre très long',
      start: '2027-04-13T22:00:00.000Z',
      tz_offset: 120,
    });
    expect(c).toMatchObject({ start: '2026-07-04T19:30:00.000Z', tz_offset: 120, summary: 'Muse' });
  });

  it('derives the same event ids as the server', async () => {
    // connectors/calendar/server/mod.rs, test stable_ids.
    expect(await calendarEventId('t1', 'abc@icloud.com', null)).toBe('84473459-d246-8fea-ba5a-f5fad77b2996');
  });

  it('imports a file again without duplicates, and keeps what the user wrote', async () => {
    const s = new Store(await memorySql());
    const t = s.saveTile({
      name: 'Spectacles',
      icon: '🎭',
      color: null,
      polarity: 'good',
      display_mode: 'frequency',
      goal_kind: null,
      goal_count: null,
      goal_period: null,
    });
    const now = Date.parse('2026-11-28T12:00:00Z');
    const items = async (text: string) => calendarItems(t.id, parseIcs(text, 'UTC'), { now });
    const first = await importCalendar(s, t.id, 'Nos spectacles', await items(SAMPLE), now);
    expect(first).toEqual({ added: 2, updated: 0, removed: 0, upcoming: 1, past: 1 });
    expect(await importCalendar(s, t.id, 'Nos spectacles', await items(SAMPLE), now)).toMatchObject({
      added: 0,
      updated: 0,
    });

    const [lion] = s.listEvents(t.id).filter((e) => e.note?.startsWith('Le Roi Lion'));
    expect(readSource(lion.source)).toEqual({
      feed: null,
      cal: 'Nos spectacles',
      uid: 'abc-1',
      note: 'Le Roi Lion · Théâtre Mogador, Paris',
    });
    // The user rates « Muse » and writes a note: an edit in LifeLog keeps the calendar's link.
    const muse = s.listEvents(t.id).find((e) => e.note === 'Muse')!;
    s.saveEvent({ id: muse.id, tile_id: t.id, occurred_at: muse.occurred_at, note: 'Génial', measures: { f: 9 } });
    expect(s.getEvent(muse.id)!.source).toBe(muse.source);

    // Le Roi Lion moves, Muse is renamed.
    const moved = SAMPLE.replace('20261212T200000', '20261213T200000').replace('SUMMARY:Muse', 'SUMMARY:Muse (live)');
    expect(await importCalendar(s, t.id, 'Nos spectacles', await items(moved), now)).toMatchObject({
      added: 0,
      updated: 2,
    });
    expect(s.getEvent(lion.id)!.occurred_at).toBe('2026-12-13T19:00:00.000Z');
    expect(s.getEvent(muse.id)).toMatchObject({ note: 'Génial', measures: { f: 9 } });

    // Cancelled: to the trash, and it stays there.
    const cancelled = moved.replace('SUMMARY:Le Roi Lion', 'SUMMARY:Le Roi Lion\r\nSTATUS:CANCELLED');
    expect((await importCalendar(s, t.id, 'Nos spectacles', await items(cancelled), now)).removed).toBe(1);
    expect(await importCalendar(s, t.id, 'Nos spectacles', await items(moved), now)).toMatchObject({
      added: 0,
      updated: 0,
    });
    expect(s.getEvent(lion.id)!.deleted_at).not.toBeNull();
  });

  it('updates the event that is left when one of two copies is in the trash', async () => {
    const s = new Store(await memorySql());
    const tile = (name: string) =>
      s.saveTile({
        name,
        icon: null,
        color: null,
        polarity: 'good',
        display_mode: 'frequency',
        goal_kind: null,
        goal_count: null,
        goal_period: null,
      }).id;
    const [a, b] = [tile('A'), tile('B')];
    const items = (id: string, text = SAMPLE) => calendarItems(id, parseIcs(text, 'UTC'));
    await importCalendar(s, b, 'Shows', await items(b));
    const copies = s.listEvents(b).map((e) => e.id);
    for (const id of copies) s.deleteEvent(id);
    await importCalendar(s, a, 'Shows', await items(a));
    s.mergeTiles(b, [{ id: a, fields: {} }]);
    const renamed = await items(b, SAMPLE.replace('SUMMARY:Muse', 'SUMMARY:Muse (live)'));
    expect(await importCalendar(s, b, 'Shows', renamed)).toMatchObject({ added: 0, updated: 1 });
    expect(s.listEvents(b).map((e) => e.note)).toContain('Muse (live)');
    for (const id of copies) expect(s.getEvent(id)?.deleted_at).toBeTruthy();
  });

  it('filters by title and leaves the past out on demand', async () => {
    const cal = parseIcs(SAMPLE, 'UTC');
    const now = Date.parse('2026-11-28T12:00:00Z');
    expect((await calendarItems('t', cal, { now, includePast: false })).map((i) => i.uid)).toEqual(['abc-1', 'abc-2']);
    expect((await calendarItems('t', cal, { now, titleFilter: 'roi' })).map((i) => i.uid)).toEqual(['abc-1']);
  });
});

describe('readSource', () => {
  it('leaves the sources of other kinds to their own readers', () => {
    expect(readSource(JSON.stringify({ lichess: 'game', uid: 'abc', user: 'alex' }))).toBeNull();
    expect(readSource(JSON.stringify({ trace: 'x', uid: 'strava:1', from: 'strava' }))).toBeNull();
    expect(readSource(JSON.stringify({ feed: null, cal: 'Cal', uid: 'u', note: null }))).not.toBeNull();
    // A linked calendar entry written before the calendar's name was kept still is a calendar entry.
    expect(readSource(JSON.stringify({ feed: 'f1', uid: 'u' }))).not.toBeNull();
  });
});
