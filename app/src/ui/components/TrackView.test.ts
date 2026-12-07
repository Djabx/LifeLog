import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import TrackView from './TrackView.svelte';

const enc = (s: string) => new TextEncoder().encode(s);
const pt = (lat: number, ele: number, min: number) =>
  `<trkpt lat="${lat}" lon="2"><ele>${ele}</ele><time>2026-12-01T08:${String(min).padStart(2, '0')}:00Z</time></trkpt>`;
const GPX = `<gpx><trk><name>Boucle</name><trkseg>${pt(48, 100, 0)}${pt(48.01, 130, 10)}${pt(48.02, 90, 20)}</trkseg></trk></gpx>`;

describe('TrackView', () => {
  it('draws the route with its figures and elevation profile', () => {
    render(TrackView, { bytes: enc(GPX) });
    expect(screen.getByText('Boucle')).toBeTruthy();
    expect(screen.getByRole('img', { name: /Tracé|Route outline/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: /altitude|Elevation profile/ })).toBeTruthy();
    expect(screen.getByText(/2[.,]22/)).toBeTruthy(); // 2.22 km
  });

  it('says so when the file has no position or is not a trace', () => {
    const a = render(TrackView, { bytes: enc('<gpx><trk><trkseg/></trk></gpx>') });
    expect(a.container.querySelector('svg')).toBeNull();
    expect(a.container.textContent).toMatch(/aucune position|no position/);
    a.unmount();
    const b = render(TrackView, { bytes: enc('???') });
    expect(b.container.textContent).toMatch(/GPX|TCX/);
  });

  it('omits the profile without elevation', () => {
    const gpx = '<gpx><trk><trkseg><trkpt lat="1" lon="1"/><trkpt lat="1.01" lon="1"/></trkseg></trk></gpx>';
    const { container } = render(TrackView, { bytes: enc(gpx) });
    expect(container.querySelectorAll('svg')).toHaveLength(1);
  });
});
