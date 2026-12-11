import { describe, expect, it } from 'vitest';
import { APPS, importerOf } from './registry';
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
