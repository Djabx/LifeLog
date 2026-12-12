import { describe, expect, it } from 'vitest';
import { APPS, importerOf, sourceOf } from './registry';
import { MANIFESTS } from './manifest';

describe('connector registry', () => {
  it('only knows connectors that have a manifest', () => {
    for (const id of Object.keys(APPS)) expect(Object.keys(MANIFESTS), id).toContain(id);
  });

  it('gives a file to the connector that claims it the most', () => {
    expect(importerOf('zip', [{ name: 'activities.csv' }, { name: 'activities/1.gpx' }])?.id).toBe('strava');
    expect(importerOf('zip', [{ name: 'apple_health_export/export.xml' }])?.id).toBe('health');
    expect(importerOf('xml', [])?.id).toBe('health');
    expect(importerOf('zip', [{ name: 'photos.jpg' }])).toBeUndefined();
  });
});

describe('what a connector knows of an entry', () => {
  it('reads the connector from event.source, nothing for a hand-typed entry', () => {
    const cal = sourceOf(JSON.stringify({ cal: 'Opéra', uid: 'u1', feed: 'f1' }));
    expect(cal).toMatchObject({
      id: 'calendar',
      key: 'cal:f1',
      name: 'Opéra',
      datesLocked: true,
      banner: 'calendar.from',
    });
    const health = sourceOf(JSON.stringify({ health: 'workout', uid: 'u' }));
    expect(health).toMatchObject({ id: 'health', key: 'health', banner: 'health.imported' });
    expect(health?.datesLocked).toBeUndefined();
    expect(sourceOf(JSON.stringify({ uid: 'u' }))).toBeUndefined();
    expect(sourceOf(null)).toBeUndefined();
    expect(sourceOf('{"note":"x"}')).toBeUndefined();
  });
});

describe('what connectors add to the screens', () => {
  it('has a calendar panel under the tile form source and a Lichess account read by the device', () => {
    expect(APPS.calendar.sourcePanel).toBeTruthy();
    expect(APPS.lichess.soloAccount).toMatchObject({ icon: '♟️', title: 'lichess.title' });
    expect(typeof APPS.lichess.soloAccount!.has()).toBe('boolean');
  });
});
