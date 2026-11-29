import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryWarning, rememberHolder } from './storage';
import { i18n } from './i18n/index.svelte';

i18n.lang = 'en';
const locked = { issue: 'locked' as const, detail: '' };

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('memoryWarning', () => {
  it('warns that data in memory is lost, or still reaches the server', () => {
    expect(memoryWarning(null, false)).toMatch(/cannot save data on this device/);
    expect(memoryWarning({ issue: 'unsupported', detail: '' }, true)).toMatch(/still reach/);
  });

  it('says where the tab holding the database was opened', () => {
    expect(memoryWarning(locked, false)).not.toMatch(/Last opened/);
    rememberHolder();
    expect(memoryWarning(locked, false)).toMatch(/Last opened: in a browser tab/);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    rememberHolder();
    expect(memoryWarning(locked, true)).toMatch(/Last opened: in the app installed/);
  });

  it('does without storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => rememberHolder()).not.toThrow();
    expect(memoryWarning(locked, false)).toMatch(/Bring that tab up/);
  });
});
