import { describe, expect, it } from 'vitest';
import { SOURCE_TAGS, sourceIcon, sourceOfTag, tagIcon } from './source-tags';

const text = (k: string) =>
  ({ 'health.origin': 'Apple Health', 'strava.origin': 'Strava', 'lichess.origin': 'Lichess' })[k] ?? k;

describe('source tags', () => {
  it('knows the tagging sources and their default icons', () => {
    expect(SOURCE_TAGS.map((s) => s.kind).sort()).toEqual(['forge', 'garmin', 'health', 'lichess', 'steam', 'strava']);
    expect(sourceIcon('strava')).toBe('🟧');
    expect(sourceIcon('forge')).toBe('🧑‍💻');
  });
  it('recognises a source tag whatever its case, and not a plain tag', () => {
    expect(sourceOfTag('apple health', text)?.kind).toBe('health');
    expect(sourceOfTag('Drinks', text)).toBeNull();
  });
  it('shows the icon the user chose for the source, else its default, else nothing', () => {
    expect(tagIcon('Strava', text, () => undefined)).toBe('🟧');
    expect(tagIcon('Strava', text, (k) => (k === 'strava' ? { icon: '🏃' } : undefined))).toBe('🏃');
    expect(tagIcon('Drinks', text, () => ({ icon: 'x' }))).toBe('');
  });
});
