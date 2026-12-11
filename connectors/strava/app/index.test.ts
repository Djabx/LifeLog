import { describe, expect, it } from 'vitest';
import app from './index';

describe('Strava in the import registry', () => {
  const claims = app.fileImport!.claims;
  it('claims a Strava export, and nothing else', () => {
    expect(claims('zip', [{ name: 'activities.csv' }, { name: 'activities/1.gpx' }])).toBe(2);
    expect(claims('zip', [{ name: 'export.xml' }])).toBe(0);
    expect(claims('zip', null)).toBe(0);
    expect(claims('xml', [])).toBe(0);
  });
});
