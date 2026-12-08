import { describe, expect, it } from 'vitest';
import { createFolds } from './folds.svelte';

describe('createFolds', () => {
  it('opens one fold at a time and closes it when toggled again', () => {
    const f = createFolds();
    f.fold('a').ontoggle();
    expect(f.fold('a').open).toBe(true);
    f.fold('b').ontoggle();
    expect(f.fold('a').open).toBe(false);
    expect(f.fold('b').open).toBe(true);
    f.fold('b').ontoggle();
    expect(f.open).toBeNull();
  });

  it('starts on the given fold and can be set from outside', () => {
    const f = createFolds('x');
    expect(f.fold('x').open).toBe(true);
    f.open = 'y';
    expect(f.fold('y').open).toBe(true);
  });
});
