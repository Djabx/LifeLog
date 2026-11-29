import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = '';
});

describe('haptic', () => {
  it('vibrates where the browser can', async () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, vibrate, userAgent: 'Android' });
    const { haptic } = await import('./haptics');
    haptic(12);
    expect(vibrate).toHaveBeenCalledWith(12);
  });

  it('toggles a hidden switch on iOS, created once', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' });
    (document as unknown as { ontouchend: null }).ontouchend = null;
    const { haptic } = await import('./haptics');
    haptic();
    const input = document.querySelector<HTMLInputElement>('input[switch]')!;
    expect(input.checked).toBe(true);
    haptic();
    expect(document.querySelectorAll('input[switch]')).toHaveLength(1);
    expect(input.checked).toBe(false);
    delete (document as unknown as { ontouchend?: null }).ontouchend;
  });

  it('does nothing elsewhere', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Firefox desktop' });
    const { haptic } = await import('./haptics');
    haptic();
    expect(document.querySelector('input[switch]')).toBeNull();
  });
});

describe('prefersReducedMotion', () => {
  it('reads the media query', async () => {
    const { prefersReducedMotion } = await import('./haptics');
    expect(prefersReducedMotion()).toBe(false);
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
    expect(prefersReducedMotion()).toBe(true);
  });
});
