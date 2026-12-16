import { describe, expect, it } from 'vitest';
import { accountIcon, detailOf } from './detail';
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

describe('accountIcon', () => {
  it('takes the icon of the button picked in the account form, else the connector icon', async () => {
    const { MANIFESTS } = await import('./manifest');
    const forge = MANIFESTS.forge;
    expect(accountIcon(forge, { kind: 'gitlab' })).toBe('🦊');
    expect(accountIcon(forge, { kind: 'nope' })).toBe(forge.icon);
    expect(accountIcon(forge, undefined)).toBe(forge.icon);
  });
});
