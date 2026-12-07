/**
 * From GPX / TCX files to entries: one entry per file, starting when the trace starts, with its
 * distance, duration and climb as measures. The entry's id comes from the file's content, so
 * importing the same file again changes nothing.
 */
import type { TrackerField } from '../types';
import { parseTrack, traceFormat, trackStats } from './track';

/** What is kept in `event.source` for an entry made from a trace file. */
export interface TraceSource {
  trace: 'gpx' | 'tcx';
  /** SHA-256 of the file. */
  uid: string;
  h: string;
}

export function readTraceSource(raw: string | null | undefined): TraceSource | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && typeof s === 'object' && typeof s.trace === 'string' && typeof s.uid === 'string' ? (s as TraceSource) : null;
  } catch {
    return null;
  }
}

export const TRACE_SLOTS = [
  { id: 'distance', name: 'Distance', unit: 'km' },
  { id: 'duration', name: 'Duration', unit: 'min' },
  { id: 'ascent', name: 'Elevation gain', unit: 'm' },
] as const;
export type TraceSlot = (typeof TRACE_SLOTS)[number]['id'];

const HINTS: Record<TraceSlot, RegExp> = {
  distance: /\bdist|\bkm\b/i,
  duration: /\bdur|\btemps\b|\btime\b|\bmin(ute)?s?\b/i,
  ascent: /d[ée]niv|ascen|climb|gain|elev|\balt/i,
};

/** What each unit a field may use is worth in the unit the value is computed in (km, min, m). */
const FACTORS: Record<TraceSlot, Record<string, number>> = {
  distance: { km: 1, m: 1000, mi: 0.621371 },
  duration: { min: 1, mn: 1, h: 1 / 60, s: 60 },
  ascent: { m: 1, ft: 3.28084 },
};

/** A field that takes a value, and what to multiply the value by to match the field's unit. */
export interface FieldTarget {
  id: string;
  factor: number;
}

/**
 * Which field of a tracker takes each value: by name, and only when its unit is one the value can
 * be converted to (a field in an unknown unit is left alone rather than filled with a wrong number).
 */
export function matchTraceFields(fields: Pick<TrackerField, 'id' | 'name' | 'unit'>[]): Record<TraceSlot, FieldTarget | null> {
  const free = [...fields];
  const out = { distance: null, duration: null, ascent: null } as Record<TraceSlot, FieldTarget | null>;
  for (const s of TRACE_SLOTS) {
    const i = free.findIndex((f) => {
      if (!HINTS[s.id].test(f.name)) return false;
      const unit = (f.unit ?? '').trim().toLowerCase();
      return unit === '' || unit in FACTORS[s.id];
    });
    if (i < 0) continue;
    const f = free.splice(i, 1)[0];
    const unit = (f.unit ?? '').trim().toLowerCase();
    out[s.id] = { id: f.id, factor: unit ? FACTORS[s.id][unit] : 1 };
  }
  return out;
}

/** An entry ready for the store. */
export interface TraceItem {
  id: string;
  trace: 'gpx' | 'tcx';
  uid: string;
  start: string;
  end: string | null;
  tz_offset: number;
  measures: Record<string, number> | null;
  note: string | null;
  hash: string;
}

/** What a file says, before anything is written (the screen lists it). */
export interface TraceFileInfo {
  name: string;
  uid: string;
  trace: 'gpx' | 'tcx';
  /** Epoch ms: the first timed point, else the file's own date. */
  start: number;
  end: number | null;
  /** True when the file has no time and the file's date stands in. */
  guessed: boolean;
  distanceKm: number;
  minutes: number | null;
  ascent: number | null;
  title: string | null;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Reads a file for the list. Throws `track:unsupported` / `track:empty`. */
export async function readTraceFile(name: string, bytes: Uint8Array, lastModified: number): Promise<TraceFileInfo> {
  const trace = traceFormat(bytes);
  const track = parseTrack(bytes);
  const stats = trackStats(track.points);
  const times = track.points.map((p) => p.time).filter((x): x is number => x != null);
  const start = times.length ? times[0] : lastModified;
  return {
    name,
    uid: await sha256Hex(bytes),
    trace: trace ?? 'gpx',
    start,
    end: times.length > 1 ? times[times.length - 1] : null,
    guessed: !times.length,
    distanceKm: stats.distance / 1000,
    minutes: stats.duration != null ? stats.duration / 60000 : null,
    ascent: stats.minEle != null ? stats.ascent : null,
    title: track.name,
  };
}

/** Same recipe as the other imports (a name-based uuid), other prefix. */
export async function traceEventId(trackerId: string, uid: string): Promise<string> {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lifelog-trace\n${trackerId}\n${uid}`))).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

export async function traceItems(trackerId: string, files: TraceFileInfo[], fields: Record<TraceSlot, FieldTarget | null>, span: boolean): Promise<TraceItem[]> {
  return Promise.all(
    files.map(async (f) => {
      const values: Record<TraceSlot, number | null> = {
        distance: round(f.distanceKm, 2),
        duration: f.minutes != null ? round(f.minutes, 1) : null,
        ascent: f.ascent != null ? Math.round(f.ascent) : null,
      };
      const measures: Record<string, number> = {};
      for (const s of TRACE_SLOTS) {
        const target = fields[s.id];
        const v = values[s.id];
        if (target && v != null) measures[target.id] = round(v * target.factor, 2);
      }
      const end = span && f.end != null ? new Date(f.end).toISOString() : null;
      return {
        id: await traceEventId(trackerId, f.uid),
        trace: f.trace,
        uid: f.uid,
        start: new Date(f.start).toISOString(),
        end,
        tz_offset: -new Date(f.start).getTimezoneOffset(),
        measures: Object.keys(measures).length ? measures : null,
        note: null,
        hash: `${end ?? ''}|${JSON.stringify(measures)}`,
      };
    }),
  );
}
