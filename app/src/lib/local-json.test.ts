import { beforeEach, describe, expect, it } from 'vitest';
import { readJson, writeJson } from './local-json';

describe('local JSON', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips an object', () => {
    writeJson('k', { a: 1 });
    expect(readJson('k', {})).toEqual({ a: 1 });
  });

  it('falls back when missing, broken or not an object', () => {
    expect(readJson('missing', { d: true })).toEqual({ d: true });
    localStorage.setItem('k', '{oops');
    expect(readJson('k', {})).toEqual({});
    localStorage.setItem('k', '42');
    expect(readJson('k', { d: 1 })).toEqual({ d: 1 });
  });
});
