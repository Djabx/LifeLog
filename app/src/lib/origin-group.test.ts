import { describe, expect, it } from 'vitest';
import { originGroup } from './origin-group';

describe('originGroup', () => {
  it('names the connector, and the account or calendar of those that have several', () => {
    expect(originGroup(null)).toBe('');
    expect(originGroup('not json')).toBe('');
    expect(originGroup('{"nope":1}')).toBe('');
    expect(originGroup(JSON.stringify({ forge: 'acc1', kind: 'github', sha: 'x' }))).toBe('forge:acc1');
    expect(originGroup(JSON.stringify({ feed: 'f1', cal: 'Perso', uid: 'u' }))).toBe('calendar:f1');
    expect(originGroup(JSON.stringify({ health: 'HKQuantityTypeIdentifierStepCount' }))).toBe('health:');
  });
});
