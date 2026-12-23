import { describe, expect, it } from 'vitest';
import { canAddShortcut, hookExamples, hookUrl, isIOS, tileHooks, type HookToken } from './webhooks';

const URL_ = 'https://lifelog.example.org/hooks/lt_abc';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

const tok = (id: string, scope: string, tile_id: string | null): HookToken => ({
  id,
  name: id,
  scope,
  tile_id,
  last_used_at: null,
});

describe('tileHooks', () => {
  it('keeps only the webhooks of this tile', () => {
    const all = [
      tok('a', 'webhook', 'sleep'),
      tok('b', 'webhook', 'run'),
      tok('c', 'export:read', null),
      tok('d', 'events:write', null),
    ];
    expect(tileHooks(all, 'sleep').map((x) => x.id)).toEqual(['a']);
    expect(tileHooks(all, 'none')).toEqual([]);
  });
});

describe('hookUrl', () => {
  it('adds the action for span tiles', () => {
    expect(hookUrl(URL_)).toBe(URL_);
    expect(hookUrl(URL_, 'start')).toBe(`${URL_}?action=start`);
    expect(hookUrl(URL_, 'toggle')).toBe(`${URL_}?action=toggle`);
  });
  it('replaces an action already there', () => {
    expect(hookUrl(`${URL_}?action=start`, 'stop')).toBe(`${URL_}?action=stop`);
  });
});

describe('hookExamples', () => {
  it('starts, stops or toggles a period', () => {
    expect(hookExamples(URL_, true)).toEqual([
      ['hook.ex.start', `curl -X POST "${URL_}?action=start"`],
      ['hook.ex.stop', `curl -X POST "${URL_}?action=stop"`],
      ['hook.ex.toggle', `curl -X POST "${URL_}?action=toggle"`],
    ]);
  });
  it('adds an event, with or without a note', () => {
    const ex = hookExamples(URL_, false);
    expect(ex.map(([k]) => k)).toEqual(['hook.ex.now', 'hook.ex.note']);
    expect(ex[0][1]).toBe(`curl -X POST ${URL_}`);
    expect(ex[1][1]).toContain('"note"');
  });
  it('names the measures of the tile in the body', () => {
    const ex = hookExamples(URL_, false, [
      { name: 'Distance', unit: 'km' },
      { name: 'Note', unit: '★' },
    ]);
    expect(ex.map(([k]) => k)).toEqual(['hook.ex.now', 'hook.ex.measures']);
    expect(ex[1][1]).toBe(
      `curl -X POST ${URL_} -H "Content-Type: application/json" -d '{"measures":{"Distance":10,"Note":4},"note":"…"}'`,
    );
  });
  it('gives the measures when a period ends, quoted for the shell', () => {
    const ex = hookExamples(URL_, true, [{ name: "Verres d'eau", unit: null }]);
    expect(ex.map(([k]) => k)).toEqual(['hook.ex.start', 'hook.ex.stop', 'hook.ex.toggle', 'hook.ex.stopMeasures']);
    expect(ex[3][1]).toContain(`"${URL_}?action=stop"`);
    expect(ex[3][1]).toContain(`"Verres d'\\''eau":10`);
  });
});

describe('isIOS', () => {
  it('recognises iPhone and iPad, even an iPad that says it is a Mac', () => {
    expect(isIOS({ userAgent: IPHONE })).toBe(true);
    expect(isIOS({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
  });
  it('leaves out Macs and Android', () => {
    expect(isIOS({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIOS({ userAgent: ANDROID, platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(false);
  });
});

describe('canAddShortcut', () => {
  it('needs iOS and a published template', () => {
    const link = 'https://www.icloud.com/shortcuts/0123456789abcdef';
    expect(canAddShortcut({ userAgent: IPHONE }, link)).toBe(true);
    expect(canAddShortcut({ userAgent: IPHONE }, '')).toBe(false);
    expect(canAddShortcut({ userAgent: ANDROID }, link)).toBe(false);
  });
});
