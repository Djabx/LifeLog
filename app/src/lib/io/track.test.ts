import { describe, expect, it } from 'vitest';
import {
  drawing,
  elevationPath,
  haversine,
  mercator,
  miniature,
  parseTrack,
  speedBucket,
  speedRange,
  speeds,
  SPEED_COLOURS,
  thin,
  trackStats,
  traceFormat,
  type Drawing,
} from './track';

const enc = (s: string) => new TextEncoder().encode(s);

const GPX = `<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Morning run</name><trkseg>
<trkpt lat="48.0000" lon="2.0000"><ele>100</ele><time>2026-12-01T08:00:00Z</time></trkpt>
<trkpt lat="48.0010" lon="2.0000"><ele>110</ele><time>2026-12-01T08:05:00Z</time></trkpt>
<trkpt lat="48.0020" lon="2.0000"><ele>111</ele><time>2026-12-01T08:10:00Z</time></trkpt>
<trkpt lat="48.0030" lon="2.0000"><ele>95</ele><time>2026-12-01T08:15:00Z</time></trkpt>
</trkseg></trk></gpx>`;

const TCX = `<?xml version="1.0"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Running"><Lap><Track>
<Trackpoint><Time>2026-12-01T08:00:00Z</Time><Position><LatitudeDegrees>48.0</LatitudeDegrees><LongitudeDegrees>2.0</LongitudeDegrees></Position><AltitudeMeters>50</AltitudeMeters></Trackpoint>
<Trackpoint><Time>2026-12-01T08:01:00Z</Time></Trackpoint>
<Trackpoint><Time>2026-12-01T08:02:00Z</Time><Position><LatitudeDegrees>48.001</LatitudeDegrees><LongitudeDegrees>2.0</LongitudeDegrees></Position></Trackpoint>
</Track></Lap></Activity></Activities></TrainingCenterDatabase>`;

describe('track', () => {
  it('measures distances on the sphere', () => {
    expect(haversine({ lat: 0, lon: 0 }, { lat: 0, lon: 0 })).toBe(0);
    // One degree of latitude is about 111.2 km.
    expect(haversine({ lat: 48, lon: 2 }, { lat: 49, lon: 2 })).toBeGreaterThan(111000);
    expect(haversine({ lat: 48, lon: 2 }, { lat: 49, lon: 2 })).toBeLessThan(111400);
  });

  it('recognises a file by its content', () => {
    expect(traceFormat(enc(GPX))).toBe('gpx');
    expect(traceFormat(enc(TCX))).toBe('tcx');
    expect(traceFormat(enc('hello'))).toBeNull();
  });

  it('reads a GPX track', () => {
    const t = parseTrack(enc(GPX));
    expect(t.name).toBe('Morning run');
    expect(t.points).toHaveLength(4);
    expect(t.points[0]).toEqual({ lat: 48, lon: 2, ele: 100, time: Date.parse('2026-12-01T08:00:00Z') });
  });

  it('falls back to a route when there is no recorded track', () => {
    const gpx =
      '<gpx><rte><name>Plan</name><rtept lat="1" lon="2"/><rtept lat="1.1" lon="2"><ele>5</ele></rtept></rte></gpx>';
    const t = parseTrack(enc(gpx));
    expect(t.name).toBe('Plan');
    expect(t.points.map((p) => p.ele)).toEqual([null, 5]);
  });

  it('skips points without a position in a TCX file', () => {
    const t = parseTrack(enc(TCX));
    expect(t.points).toHaveLength(2);
    expect(t.points[0].ele).toBe(50);
    expect(t.points[1].ele).toBeNull();
  });

  it('skips positions that are not on the globe', () => {
    const astray = (lat: string, lon: string) => `<trkpt lat="${lat}" lon="${lon}"></trkpt></trkseg>`;
    for (const point of [astray('48', '1e20'), astray('48', '-180.1'), astray('90.1', '2')])
      expect(parseTrack(enc(GPX.replace('</trkseg>', point))).points).toHaveLength(4);
    expect(parseTrack(enc(GPX.replace('</trkseg>', astray('-90', '180')))).points).toHaveLength(5);
    const tcx = TCX.replace('>2.0</LongitudeDegrees>', '>1e20</LongitudeDegrees>');
    expect(parseTrack(enc(tcx)).points).toHaveLength(1);
  });

  it('refuses what it cannot read', () => {
    expect(() => parseTrack(enc('nope'))).toThrow('track:unsupported');
    expect(() => parseTrack(enc('<gpx><trk'))).toThrow('track:unsupported');
    expect(() => parseTrack(enc('<gpx><trk><trkseg/></trk></gpx>'))).toThrow('track:empty');
  });

  it('computes distance, climbing, descent and duration', () => {
    const s = trackStats(parseTrack(enc(GPX)).points);
    expect(s.distance).toBeGreaterThan(330);
    expect(s.distance).toBeLessThan(337);
    expect(s.ascent).toBe(10); // 100 -> 110, the 110 -> 111 step is noise
    expect(s.descent).toBe(15);
    expect(s.minEle).toBe(95);
    expect(s.maxEle).toBe(111);
    expect(s.duration).toBe(15 * 60_000);
    expect(s.cumul).toHaveLength(4);
    expect(s.cumul[0]).toBe(0);
  });

  it('handles a file without elevation or time', () => {
    const s = trackStats([
      { lat: 0, lon: 0, ele: null, time: null },
      { lat: 0, lon: 0.001, ele: null, time: null },
    ]);
    expect(s.minEle).toBeNull();
    expect(s.duration).toBeNull();
    expect(s.ascent).toBe(0);
  });

  it('thins a long list evenly, keeping both ends', () => {
    const a = Array.from({ length: 1000 }, (_, i) => i);
    const t = thin(a, 10);
    expect(t).toHaveLength(10);
    expect(t[0]).toBe(0);
    expect(t[9]).toBe(999);
    expect(thin([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });

  it('places positions on the Web Mercator square', () => {
    expect(mercator({ lat: 0, lon: 0 })).toEqual([0.5, 0.5]);
    // North is up, east is right, and the poles stay inside the square.
    expect(mercator({ lat: 48, lon: 2 })[1]).toBeLessThan(0.5);
    expect(mercator({ lat: 48, lon: 2 })[0]).toBeGreaterThan(0.5);
    expect(mercator({ lat: 90, lon: 0 })[1]).toBeCloseTo(0, 6);
  });

  it('takes the speed around each point, when the file has times', () => {
    // 10 m every 5 s: 2 m/s everywhere.
    const points = [0, 1, 2, 3, 4, 5].map((i) => ({ lat: 0, lon: 0, ele: null, time: i * 5000 }));
    const cumul = points.map((_, i) => i * 10);
    expect(speeds(points, cumul)).toEqual([2, 2, 2, 2, 2, 2]);
    // Sparse recording: the neighbours are still used.
    const sparse = points.map((p, i) => ({ ...p, time: i * 60_000 }));
    expect(speeds(sparse, cumul)[2]).toBeCloseTo(10 / 60);
    expect(
      speeds(
        points.map((p) => ({ ...p, time: null })),
        cumul,
      ),
    ).toEqual(points.map(() => null));
    expect(speeds([points[0]], [0])).toEqual([null]);
  });

  it('spreads the colours between slow and fast, ignoring spikes', () => {
    const values = [null, ...Array.from({ length: 100 }, (_, i) => 1 + i / 100), 50];
    const range = speedRange(values)!;
    expect(range[0]).toBeGreaterThan(1);
    expect(range[1]).toBeLessThan(2.1);
    expect(speedBucket(0, range)).toBe(0);
    expect(speedBucket(50, range)).toBe(SPEED_COLOURS.length - 1);
    expect(speedBucket(3, [3, 3])).toBe(3);
    expect(speedRange([null, 0])).toBeNull();
  });

  it('draws a miniature inside its box and an elevation profile', () => {
    const d = drawing(enc(GPX)) as Drawing;
    const paths = miniature(d, 92);
    const xy = paths.flatMap(([, p]) => p.match(/-?[\d.]+ -?[\d.]+/g)!.map((v) => v.split(' ').map(Number)));
    expect(xy.length).toBeGreaterThan(2);
    for (const [x, y] of xy) {
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(9.9);
      expect(Math.max(x, y)).toBeLessThanOrEqual(82.1);
    }
    expect(elevationPath(d, 350, 56)).toMatch(/^M0\.0 .*L350\.0 /);
    const flat = { ...d, stats: { ...d.stats, minEle: null } };
    expect(elevationPath(flat, 350, 56)).toBe('');
  });
});
