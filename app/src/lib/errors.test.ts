import { describe, expect, it } from 'vitest';
import { coded, errorText } from './errors';
import { i18n, t } from './i18n/index.svelte';

describe('coded errors of the data layer', () => {
  it('carries the key and its values, and the page says them in its language', () => {
    i18n.lang = 'en';
    expect(errorText(coded('err.tile_unknown').message, t)).toBe('Tile not found');
    expect(errorText(coded('err.sqlite_unreadable', { code: 26 }).message, t)).toBe('Unreadable SQLite file (code 26)');
    i18n.lang = 'fr';
    expect(errorText(coded('err.newer_file').message, t)).toBe(
      "Ce fichier vient d'une version plus récente de LifeLog.",
    );
  });

  it('leaves any other message as it is, and a key this app does not know', () => {
    expect(errorText('disk full', t)).toBe('disk full');
    expect(errorText('err.nope', t)).toBe('err.nope');
    expect(errorText('err.tile_unknown|{oops', t)).toBe('err.tile_unknown|{oops');
  });
});
