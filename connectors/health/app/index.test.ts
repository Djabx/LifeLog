import { describe, expect, it } from 'vitest';
import app from './index';

describe('Apple Health in the import registry', () => {
  const claims = app.fileImport!.claims;
  it('claims an XML file and a zip with an export.xml, loosely an unreadable zip', () => {
    expect(claims('xml', [])).toBe(2);
    expect(claims('zip', [{ name: 'apple_health_export/export.xml' }])).toBe(1);
    expect(claims('zip', null)).toBe(1);
    expect(claims('zip', [{ name: 'other.txt' }])).toBe(0);
  });
});
