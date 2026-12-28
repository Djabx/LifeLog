import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import TrackView from './TrackView.svelte';

const enc = (s: string) => new TextEncoder().encode(s);
const pt = (lat: number, ele: number, min: number) =>
  `<trkpt lat="${lat}" lon="2"><ele>${ele}</ele><time>2026-12-01T08:${String(min).padStart(2, '0')}:00Z</time></trkpt>`;
const GPX = `<gpx><trk><name>Boucle</name><trkseg>${pt(48, 100, 0)}${pt(48.01, 130, 10)}${pt(48.02, 90, 20)}</trkseg></trk></gpx>`;

describe('TrackView', () => {
  it('draws the route with its figures and elevation profile', () => {
    render(TrackView, { bytes: enc(GPX) });
    expect(screen.getByText('Boucle')).toBeTruthy();
    expect(screen.getByRole('application', { name: /Tracé|Route outline/ })).toBeTruthy();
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
    expect(screen.queryByRole('img', { name: /altitude|Elevation profile/ })).toBeNull();
    // No time either: no speed, no legend.
    expect(container.querySelector('.legend')).toBeNull();
    expect(container.querySelector('input[type=range]')).toBeNull();
  });

  it('colours the route by speed and marks the point chosen on the profile', async () => {
    const { container } = render(TrackView, { bytes: enc(GPX) });
    expect(screen.getByRole('img', { name: /vitesse|Speed profile/ })).toBeTruthy();
    expect(container.querySelector('.legend')).toBeTruthy();
    const strokes = [...container.querySelectorAll('g path')].map((p) => p.getAttribute('stroke'));
    expect(new Set(strokes).size).toBeGreaterThan(1);
    expect(container.querySelector('.cursor')).toBeNull();
    await fireEvent.input(screen.getByRole('slider'), { target: { value: '1000' } });
    expect(container.querySelector('.cursor')).toBeTruthy();
    expect(container.querySelector('.readout')?.textContent).toMatch(/2[.,]22 km · 20 min/);
  });

  it('asks OpenStreetMap for nothing until the background is turned on', async () => {
    localStorage.clear();
    const { container } = render(TrackView, { bytes: enc(GPX) });
    expect(container.querySelector('img')).toBeNull();
    const toggle = screen.getByRole('button', { name: /Fond de carte|Map background/ });
    // Refused the first time: nothing is asked of OpenStreetMap.
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    await fireEvent.click(toggle);
    expect(ask).toHaveBeenCalledWith(expect.stringMatching(/openstreetmap\.org/));
    expect(container.querySelector('img')).toBeNull();
    await fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    const tile = container.querySelector('img')!;
    expect(tile.getAttribute('src')).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    expect(tile.getAttribute('referrerpolicy')).toBe('origin');
    expect(screen.getByRole('link', { name: /OpenStreetMap/ })).toBeTruthy();
    await fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('img')).toBeNull());
    // Agreed once: not asked again.
    await fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    expect(ask).toHaveBeenCalledTimes(2);
    ask.mockRestore();
    localStorage.clear();
  });

  it('zooms with the buttons, the wheel and two fingers, and recentres', async () => {
    const { container } = render(TrackView, { bytes: enc(GPX) });
    const group = () => container.querySelector('g')!.getAttribute('transform')!;
    const map = screen.getByRole('application', { name: /Tracé|Route outline/ });
    const start = group();
    await fireEvent.click(screen.getByRole('button', { name: /^Zoomer|Zoom in/ }));
    expect(group()).toContain('scale(1.6)');
    await fireEvent.click(screen.getByRole('button', { name: /Dézoomer|Zoom out/ }));
    await fireEvent.wheel(map, { deltaY: -200 });
    expect(group()).not.toBe(start);
    await fireEvent.click(screen.getByRole('button', { name: /Recentrer|Recentre/ }));
    expect(group()).toBe(start);
    const finger = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', id: number, x: number) =>
      fireEvent[type](map, { pointerId: id, clientX: x, clientY: 100 });
    await finger('pointerDown', 1, 100);
    await finger('pointerMove', 1, 130);
    expect(group()).not.toBe(start);
    await finger('pointerDown', 2, 200);
    await finger('pointerMove', 2, 270);
    expect(group()).toContain('scale(2)');
    await finger('pointerUp', 1, 130);
    await finger('pointerUp', 2, 270);
  });

  it('shows the tapped point of the route and can give the map the whole screen', async () => {
    const { container } = render(TrackView, { bytes: enc(GPX) });
    const map = screen.getByRole('application', { name: /Tracé|Route outline/ });
    const start = container.querySelector('circle')!;
    const at = { pointerId: 1, clientX: Number(start.getAttribute('cx')), clientY: Number(start.getAttribute('cy')) };
    await fireEvent.pointerDown(map, at);
    await fireEvent.pointerUp(map, at);
    expect(container.querySelector('.cursor')).toBeTruthy();
    expect(container.querySelector('.readout')?.textContent).toMatch(/0 (km|k)/);
    const fold = screen.getByRole('button', { name: /Détails|Details/ });
    await fireEvent.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows the point at the centre with the Enter key', async () => {
    const { container } = render(TrackView, { bytes: enc(GPX) });
    const map = screen.getByRole('application', { name: /Tracé|Route outline/ });
    await fireEvent.keyDown(map, { key: 'Enter' });
    expect(container.querySelector('.cursor')).toBeTruthy();
  });
});
