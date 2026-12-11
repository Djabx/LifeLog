import { describe, expect, it } from 'vitest';
import { haversine, parseTrack, project, thin, trackStats, traceFormat } from './track';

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

  it('projects inside the box without stretching the shape', () => {
    expect(project([], 100, 100)).toEqual([]);
    const pts = project(
      [
        { lat: 0, lon: 0 },
        { lat: 1, lon: 0 },
        { lat: 1, lon: 1 },
      ],
      200,
      100,
      10,
    );
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(10 - 1e-6);
      expect(x).toBeLessThanOrEqual(190 + 1e-6);
      expect(y).toBeGreaterThanOrEqual(10 - 1e-6);
      expect(y).toBeLessThanOrEqual(90 + 1e-6);
    }
    // North is up: the first point (lat 0) is lower than the second (lat 1).
    expect(pts[0][1]).toBeGreaterThan(pts[1][1]);
    // A single point does not blow up.
    expect(project([{ lat: 3, lon: 3 }], 100, 100)[0].every(Number.isFinite)).toBe(true);
  });
});
