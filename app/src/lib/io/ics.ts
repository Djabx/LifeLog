/**
 * Calendar files (.ics, RFC 5545): their events become events of a tracker.
 *
 * Same rules as the server (`server/src/calendar`), which reads linked calendars: an event
 * keeps an id derived from its calendar UID, so importing a file again, or linking the same
 * calendar on the server, updates events instead of duplicating them. Recurring events
 * (RRULE) count as their first occurrence only, plus occurrences listed on their own.
 */

export interface CalEvent {
  uid: string;
  /** RECURRENCE-ID as written, for an occurrence listed on its own. */
  recurrence: string | null;
  summary: string;
  location: string | null;
  /** ISO instants. */
  start: string;
  end: string | null;
  /** Local offset at the start, in minutes (+60 for Paris in winter). */
  tz_offset: number;
  all_day: boolean;
  cancelled: boolean;
}

export interface Calendar {
  name: string | null;
  events: CalEvent[];
}

/** Where a calendar event comes from, as stored in `event.source`. */
export interface EventSource {
  /** Linked calendar on the server; null for a file import. */
  feed: string | null;
  cal: string;
  uid: string;
  /** The note the calendar gave (« Title · Place »), to tell it from a note written in LifeLog. */
  note: string | null;
}

export function readSource(raw: string | null | undefined): EventSource | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && typeof s === 'object' && typeof s.uid === 'string' && typeof s.health !== 'string' ? (s as EventSource) : null;
  } catch {
    return null;
  }
}

/** What LifeLog writes in the note: « Title · Place ». */
export function calendarNote(e: Pick<CalEvent, 'summary' | 'location'>): string | null {
  const parts = [e.summary, e.location].map((s) => (s ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join(' · ').slice(0, 2000) : null;
}

/** Id of the LifeLog event made from a calendar event (same recipe as the server). */
export async function calendarEventId(trackerId: string, uid: string, recurrence: string | null): Promise<string> {
  const data = new TextEncoder().encode(`lifelog-calendar\n${trackerId}\n${uid}\n${recurrence ?? ''}`);
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) out[out.length - 1] += line.slice(1);
    else if (line) out.push(line);
  }
  return out;
}

function parseLine(line: string): Prop | null {
  let quoted = false;
  let split = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ':' && !quoted) {
      split = i;
      break;
    }
  }
  if (split < 0) return null;
  const parts: string[] = [];
  let cur = '';
  quoted = false;
  for (const c of line.slice(0, split)) {
    if (c === '"') quoted = !quoted;
    else if (c === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
  }
  return { name: parts[0].toUpperCase(), params, value: line.slice(split + 1) };
}

function unescape(s: string): string {
  return s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

function validZone(tz: string | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Offset of a time zone at an instant, in minutes. */
export function zoneOffset(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** UTC instant of a wall-clock time in a time zone. */
function zonedToUtc(wall: number, tz: string): number {
  let ms = wall - zoneOffset(wall, tz) * 60_000;
  ms = wall - zoneOffset(ms, tz) * 60_000;
  return ms;
}

function parseTime(p: Prop, defaultTz: string): { ms: number; offset: number; allDay: boolean } | null {
  const v = p.value.trim();
  const tz = validZone(p.params.TZID?.replace(/^"|"$/g, '').replace(/^\//, '')) ?? defaultTz;
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/i.exec(v);
  if (!m) return null;
  const allDay = p.params.VALUE?.toUpperCase() === 'DATE' || m[4] === undefined;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], allDay ? 0 : +m[4], allDay ? 0 : +m[5], allDay ? 0 : +m[6]);
  const ms = !allDay && m[7] ? wall : zonedToUtc(wall, tz);
  return { ms, offset: zoneOffset(ms, tz), allDay };
}

/** Reads the events of a calendar file. Floating times use the calendar's zone, else `defaultTz`. */
export function parseIcs(text: string, defaultTz: string = Intl.DateTimeFormat().resolvedOptions().timeZone): Calendar {
  const props = unfold(text).map(parseLine).filter((p): p is Prop => p !== null);
  let name: string | null = null;
  let tz = defaultTz;
  for (const p of props) {
    if (p.name === 'X-WR-CALNAME' && p.value.trim()) name = unescape(p.value).trim();
    if (p.name === 'X-WR-TIMEZONE') tz = validZone(p.value.trim()) ?? tz;
  }
  const events: CalEvent[] = [];
  const depth: string[] = [];
  let cur: Prop[] = [];
  for (const p of props) {
    if (p.name === 'BEGIN') {
      depth.push(p.value.trim().toUpperCase());
      if (depth.at(-1) === 'VEVENT') cur = [];
    } else if (p.name === 'END') {
      if (depth.pop() === 'VEVENT') {
        const e = build(cur, tz);
        if (e) events.push(e);
      }
    } else if (depth.at(-1) === 'VEVENT') cur.push(p);
  }
  return { name, events };
}

function build(props: Prop[], tz: string): CalEvent | null {
  const get = (n: string) => props.find((p) => p.name === n);
  const uid = get('UID')?.value.trim();
  const dtstart = get('DTSTART');
  if (!uid || !dtstart) return null;
  const start = parseTime(dtstart, tz);
  if (!start) return null;
  const dtend = get('DTEND');
  const end = dtend ? parseTime(dtend, tz) : null;
  const location = get('LOCATION');
  return {
    uid,
    recurrence: get('RECURRENCE-ID')?.value.trim() ?? null,
    summary: unescape(get('SUMMARY')?.value ?? ''),
    location: location && location.value.trim() ? unescape(location.value) : null,
    start: new Date(start.ms).toISOString(),
    end: end && end.ms > start.ms ? new Date(end.ms).toISOString() : null,
    tz_offset: start.offset,
    all_day: start.allDay,
    cancelled: get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
  };
}

/** A calendar event ready for the store: its LifeLog id is computed. */
export interface CalendarItem {
  id: string;
  uid: string;
  start: string;
  end: string | null;
  tz_offset: number;
  note: string | null;
  cancelled: boolean;
}

export interface CalendarImportSummary {
  added: number;
  updated: number;
  removed: number;
  upcoming: number;
  past: number;
}

export interface CalendarImportOptions {
  /** Keeps only events whose title contains this (case-insensitive). */
  titleFilter?: string | null;
  /** Keeps past events too (default). */
  includePast?: boolean;
  now?: number;
}

export async function calendarItems(trackerId: string, cal: Calendar, opts: CalendarImportOptions = {}): Promise<CalendarItem[]> {
  const filter = opts.titleFilter?.trim().toLocaleLowerCase();
  const now = opts.now ?? Date.now();
  const kept = cal.events
    .filter((e) => !filter || e.summary.toLocaleLowerCase().includes(filter))
    .filter((e) => opts.includePast !== false || Date.parse(e.start) > now);
  return Promise.all(
    kept.map(async (e) => ({
      id: await calendarEventId(trackerId, e.uid, e.recurrence),
      uid: e.uid,
      start: e.start,
      end: e.end,
      tz_offset: e.tz_offset,
      note: calendarNote(e),
      cancelled: e.cancelled,
    })),
  );
}
