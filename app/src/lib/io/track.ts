import { isFit, readFit } from './fit';

/** GPS traces (GPX, TCX, FIT): parsed on demand for the viewer, never kept in memory. */

export interface TrackPoint {
  lat: number;
  lon: number;
  /** Elevation in metres, when the file has it. */
  ele: number | null;
  /** Epoch milliseconds, when the file has it. */
  time: number | null;
}

export interface Track {
  name: string | null;
  points: TrackPoint[];
}

export interface TrackStats {
  /** Metres. */
  distance: number;
  /** Metres climbed / descended (small wobbles ignored). */
  ascent: number;
  descent: number;
  minEle: number | null;
  maxEle: number | null;
  /** Milliseconds between the first and last timed point, or null. */
  duration: number | null;
  /** Cumulative distance (m) at each point, same length as the points. */
  cumul: number[];
}

const EARTH = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(a: Pick<TrackPoint, 'lat' | 'lon'>, b: Pick<TrackPoint, 'lat' | 'lon'>): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

const num = (s: string | null | undefined): number | null => {
  if (s == null || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

function time(s: string | null | undefined): number | null {
  if (!s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

/** First direct-or-nested child with this local name (namespaces vary between exporters). */
function child(el: Element, name: string): Element | null {
  for (const c of Array.from(el.getElementsByTagName('*'))) if (c.localName === name) return c;
  return null;
}

/** Direct children only, by local name. */
function kids(el: Element, name: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === name);
}

const text = (el: Element | null) => el?.textContent ?? null;

function parseGpx(doc: Document): Track {
  const points: TrackPoint[] = [];
  const all = Array.from(doc.getElementsByTagName('*'));
  for (const el of all) {
    if (el.localName !== 'trkpt') continue;
    const lat = num(el.getAttribute('lat'));
    const lon = num(el.getAttribute('lon'));
    if (lat == null || lon == null) continue;
    points.push({
      lat,
      lon,
      ele: num(text(kids(el, 'ele')[0] ?? null)),
      time: time(text(kids(el, 'time')[0] ?? null)),
    });
  }
  // A route (no recorded track) is still worth drawing.
  if (!points.length) {
    for (const el of all) {
      if (el.localName !== 'rtept') continue;
      const lat = num(el.getAttribute('lat'));
      const lon = num(el.getAttribute('lon'));
      if (lat == null || lon == null) continue;
      points.push({
        lat,
        lon,
        ele: num(text(kids(el, 'ele')[0] ?? null)),
        time: time(text(kids(el, 'time')[0] ?? null)),
      });
    }
  }
  const trk = all.find((e) => e.localName === 'trk' || e.localName === 'rte');
  const name = trk ? text(kids(trk, 'name')[0] ?? null)?.trim() || null : null;
  return { name, points };
}

function parseTcx(doc: Document): Track {
  const points: TrackPoint[] = [];
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (el.localName !== 'Trackpoint') continue;
    const pos = child(el, 'Position');
    if (!pos) continue; // indoor lap: no position
    const lat = num(text(child(pos, 'LatitudeDegrees')));
    const lon = num(text(child(pos, 'LongitudeDegrees')));
    if (lat == null || lon == null) continue;
    points.push({
      lat,
      lon,
      ele: num(text(kids(el, 'AltitudeMeters')[0] ?? null)),
      time: time(text(kids(el, 'Time')[0] ?? null)),
    });
  }
  return { name: null, points };
}

/** What a trace file is, from its first bytes: 'gpx', 'tcx', 'fit' or null. */
export function traceFormat(bytes: Uint8Array): 'gpx' | 'tcx' | 'fit' | null {
  if (isFit(bytes)) return 'fit';
  const head = new TextDecoder().decode(bytes.subarray(0, 2048));
  if (/<gpx[\s>]/i.test(head)) return 'gpx';
  if (/<TrainingCenterDatabase[\s>]/.test(head)) return 'tcx';
  return null;
}

/** Reads a GPX, TCX or FIT file. Throws `track:unsupported` for anything else, `track:empty` without a single position. */
export function parseTrack(bytes: Uint8Array): Track {
  const format = traceFormat(bytes);
  if (!format) throw new Error('track:unsupported');
  if (format === 'fit') {
    let points: TrackPoint[];
    try {
      points = readFit(bytes);
    } catch {
      throw new Error('track:unsupported');
    }
    if (!points.length) throw new Error('track:empty');
    return { name: null, points };
  }
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('track:unsupported');
  const track = format === 'gpx' ? parseGpx(doc) : parseTcx(doc);
  if (!track.points.length) throw new Error('track:empty');
  return track;
}

/** Elevation changes under this many metres are GPS noise, not climbing. */
const NOISE = 3;

export function trackStats(points: TrackPoint[]): TrackStats {
  const cumul: number[] = [];
  let distance = 0;
  let ascent = 0;
  let descent = 0;
  let minEle: number | null = null;
  let maxEle: number | null = null;
  let ref: number | null = null; // last elevation that counted
  let first: number | null = null;
  let last: number | null = null;
  points.forEach((p, i) => {
    if (i > 0) distance += haversine(points[i - 1], p);
    cumul.push(distance);
    if (p.ele != null) {
      minEle = minEle == null ? p.ele : Math.min(minEle, p.ele);
      maxEle = maxEle == null ? p.ele : Math.max(maxEle, p.ele);
      if (ref == null) ref = p.ele;
      else if (p.ele - ref >= NOISE) {
        ascent += p.ele - ref;
        ref = p.ele;
      } else if (ref - p.ele >= NOISE) {
        descent += ref - p.ele;
        ref = p.ele;
      }
    }
    if (p.time != null) {
      if (first == null) first = p.time;
      last = p.time;
    }
  });
  return {
    distance,
    ascent,
    descent,
    minEle,
    maxEle,
    duration: first != null && last != null ? last - first : null,
    cumul,
  };
}

/** At most `max` points, evenly spread, always keeping the first and the last. */
export function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  const step = (items.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(items[Math.round(i * step)]);
  return out;
}

/**
 * Projects the points to an `w` x `h` box (SVG user units, y downwards) keeping the aspect ratio,
 * with a margin. Longitude is scaled by cos(latitude) so the shape is not stretched.
 */
export function project(
  points: Pick<TrackPoint, 'lat' | 'lon'>[],
  w: number,
  h: number,
  margin = 12,
): [number, number][] {
  if (!points.length) return [];
  let minLat = Infinity,
    maxLat = -Infinity,
    minLon = Infinity,
    maxLon = -Infinity;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLon = Math.min(minLon, p.lon);
    maxLon = Math.max(maxLon, p.lon);
  }
  const k = Math.cos(rad((minLat + maxLat) / 2));
  const spanX = Math.max((maxLon - minLon) * k, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const scale = Math.min((w - 2 * margin) / spanX, (h - 2 * margin) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;
  return points.map((p) => [offX + (p.lon - minLon) * k * scale, offY + (maxLat - p.lat) * scale]);
}
