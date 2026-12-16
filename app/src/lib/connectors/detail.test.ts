import { describe, expect, it } from 'vitest';
import { detailOf } from './detail';
import type { Manifest } from './manifest';

const m = { account_detail: 'instance' } as Manifest;

describe('detailOf', () => {
  it('shows the instance without its scheme and links it', () => {
    expect(detailOf(m, { instance: 'https://framagit.org/' })).toEqual({
      text: 'framagit.org',
      href: 'https://framagit.org/',
    });
  });
  it('has nothing without a key, a value or a setting', () => {
    expect(detailOf({} as Manifest, { instance: 'x' })).toBeNull();
    expect(detailOf(m, { instance: '  ' })).toBeNull();
    expect(detailOf(m, undefined)).toBeNull();
  });
});
