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

/** A latitude or longitude, or null when it is not on the globe. */
const degrees = (s: string | null | undefined, max: 90 | 180): number | null => {
  const n = num(s);
  return n != null && Math.abs(n) <= max ? n : null;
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
    const lat = degrees(el.getAttribute('lat'), 90);
    const lon = degrees(el.getAttribute('lon'), 180);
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
      const lat = degrees(el.getAttribute('lat'), 90);
      const lon = degrees(el.getAttribute('lon'), 180);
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
    const lat = degrees(text(child(pos, 'LatitudeDegrees')), 90);
    const lon = degrees(text(child(pos, 'LongitudeDegrees')), 180);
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

/** A position on the Web Mercator square, both axes in 0..1, y downwards: what map tiles use. */
export function mercator(p: Pick<TrackPoint, 'lat' | 'lon'>): [number, number] {
  const lat = Math.max(-85.05112878, Math.min(85.05112878, p.lat));
  return [(p.lon + 180) / 360, (1 - Math.asinh(Math.tan(rad(lat))) / Math.PI) / 2];
}

/**
 * Speed (m/s) around each point, over about `window` milliseconds so GPS jitter does not show,
 * or null where the file has no usable time.
 */
export function speeds(points: TrackPoint[], cumul: number[], window = 20_000): (number | null)[] {
  const half = window / 2;
  let a = 0;
  let b = 0;
  return points.map((p, i) => {
    const now = p.time;
    if (now == null) return null;
    while (a < i && (points[a].time == null || now - points[a].time! > half)) a++;
    // Sparse recordings: keep at least the previous point.
    const from = a === i && i > 0 && points[i - 1].time != null ? i - 1 : a;
    b = Math.max(b, i);
    while (b + 1 < points.length && points[b + 1].time != null && points[b + 1].time! - now <= half) b++;
    const to = b === i && i + 1 < points.length && points[i + 1].time != null ? i + 1 : b;
    const t0 = points[from].time;
    const t1 = points[to].time;
    if (t0 == null || t1 == null || t1 <= t0) return null;
    return (cumul[to] - cumul[from]) / ((t1 - t0) / 1000);
  });
}

/** Slow to fast, as sports watches draw it. */
export const SPEED_COLOURS = ['#2563eb', '#0891b2', '#16a34a', '#65a30d', '#eab308', '#f97316', '#dc2626'];

/** The speeds the colour scale runs between: the 5th and 95th percentiles, so one spike does not flatten it. */
export function speedRange(values: (number | null)[]): [number, number] | null {
  const v = values.filter((x): x is number => x != null).sort((x, y) => x - y);
  if (!v.length || v[v.length - 1] <= 0) return null;
  const at = (q: number) => v[Math.round(q * (v.length - 1))];
  return [at(0.05), at(0.95)];
}

const DRAWN = 1500;
/** The colour of a route whose file has no usable time. */
const PLAIN = '#5b3df5';

/** What the screens draw from a trace file. Only the kept points stay in memory. */
export interface Drawing {
  name: string | null;
  stats: TrackStats;
  points: TrackPoint[];
  /** Metres from the start, elapsed ms and speed (m/s) at each kept point. */
  dist: number[];
  elapsed: (number | null)[];
  speed: (number | null)[];
  /** The 99th percentile of the speeds, so that one GPS jump is not the record. */
  maxSpeed: number | null;
  range: [number, number] | null;
  /** One colour per segment. */
  colours: string[];
}

/** Reads and thins a trace for drawing, or says why it cannot be drawn. */
export function drawing(bytes: Uint8Array): Drawing | 'empty' | 'unsupported' {
  try {
    const track = parseTrack(bytes);
    const stats = trackStats(track.points);
    const all = speeds(track.points, stats.cumul);
    const idx = thin(
      track.points.map((_, i) => i),
      DRAWN,
    );
    const points = idx.map((i) => track.points[i]);
    const speed = idx.map((i) => all[i]);
    const t0 = track.points.find((p) => p.time != null)?.time;
    const range = speedRange(all);
    const sorted = all.filter((v): v is number => v != null).sort((a, b) => a - b);
    return {
      name: track.name,
      stats,
      points,
      dist: idx.map((i) => stats.cumul[i]),
      elapsed: points.map((p) => (p.time != null && t0 != null ? p.time - t0 : null)),
      speed,
      maxSpeed: range ? sorted[Math.round(0.99 * (sorted.length - 1))] : null,
      range,
      colours: speed.slice(1).map((v, i) => {
        const both = v ?? speed[i];
        return range && both != null ? SPEED_COLOURS[speedBucket(both, range)] : PLAIN;
      }),
    };
  } catch (e) {
    return e instanceof Error && e.message === 'track:empty' ? 'empty' : 'unsupported';
  }
}

/** Index in `SPEED_COLOURS` for a speed. */
export function speedBucket(speed: number, [lo, hi]: [number, number]): number {
  const n = SPEED_COLOURS.length;
  if (hi - lo < 1e-6) return Math.floor(n / 2);
  return Math.max(0, Math.min(n - 1, Math.floor(((speed - lo) / (hi - lo)) * n)));
}

/** An SVG line of values along the distance, in a `w` x `h` box; empty with fewer than two values. */
export function chartPath(
  dist: number[],
  values: (number | null)[],
  lo: number,
  span: number,
  w: number,
  h: number,
): string {
  const total = dist[dist.length - 1] || 1;
  const parts: string[] = [];
  values.forEach((v, i) => {
    if (v == null) return;
    const x = (dist[i] / total) * w;
    const y = h - 3 - ((v - lo) / span) * (h - 8);
    parts.push(`${parts.length ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
  });
  return parts.length > 1 ? parts.join('') : '';
}

/** The elevation profile of a drawing, or an empty string without elevation. */
export function elevationPath(d: Drawing, w: number, h: number): string {
  const { minEle, maxEle, distance } = d.stats;
  if (minEle == null || maxEle == null || !(distance > 0)) return '';
  const ele = d.points.map((p) => p.ele);
  return chartPath(d.dist, ele, minEle, Math.max(maxEle - minEle, 10), w, h);
}

/** A route small enough for a list: one path per colour in a `size` x `size` box. */
export function miniature(d: Drawing, size: number, margin = 10): [colour: string, path: string][] {
  const idx = thin(
    d.points.map((_, i) => i),
    90,
  );
  const world = idx.map((i) => mercator(d.points[i]));
  const xs = world.map((p) => p[0]);
  const ys = world.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = (size - 2 * margin) / Math.max(x1 - x0, y1 - y0, 1e-9);
  const at = (i: number) =>
    `${(size / 2 + (xs[i] - (x0 + x1) / 2) * k).toFixed(1)} ${(size / 2 + (ys[i] - (y0 + y1) / 2) * k).toFixed(1)}`;
  const by = new Map<string, string>();
  for (let i = 0; i + 1 < idx.length; i++) {
    const c = d.colours[idx[i]];
    by.set(c, `${by.get(c) ?? ''}M${at(i)}L${at(i + 1)}`);
  }
  return [...by];
}
