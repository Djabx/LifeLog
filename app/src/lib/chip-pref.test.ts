import { beforeEach, describe, expect, it } from 'vitest';
import { chipPref } from './chip-pref.svelte';

describe('chipPref', () => {
  beforeEach(() => localStorage.clear());

  it('remembers a choice per chip and across instances', () => {
    const a = chipPref<'x' | 'y'>('k');
    expect(a.get('home')).toBeUndefined();
    a.set('home', 'x');
    a.set('work', 'y');
    expect(a.get('home')).toBe('x');
    expect(chipPref<'x' | 'y'>('k').get('work')).toBe('y');
  });
});
