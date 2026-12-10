import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sync/client', () => ({ api: vi.fn() }));

const account = (over: object) => ({ id: 'a1', kind: 'github', base_url: 'https://github.com', login: 'alex', name: null, icon: null, emails: [], created_at: '', ...over });

describe('sources', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps the look chosen for Apple Health or Strava on this device, half-set looks included', async () => {
    const { setFileLook, lookOf, fileLookOf } = await import('./sources.svelte');
    expect(lookOf('strava')).toBeUndefined();
    setFileLook('strava', 'Sorties', '🚵');
    expect(lookOf('strava')).toEqual({ icon: '🚵', label: 'Sorties' });
    setFileLook('health', '', '💗');
    expect(lookOf('health')).toEqual({ icon: '💗', label: '' });
    vi.resetModules();
    const again = await import('./sources.svelte');
    expect(again.lookOf('strava')).toEqual({ icon: '🚵', label: 'Sorties' });
    again.setFileLook('strava', '', '');
    expect(again.fileLookOf('strava')).toBeUndefined();
    expect(fileLookOf('health')).toBeDefined();
  });

  it('names the sources from the server, and keeps them for offline', async () => {
    const { api } = await import('./sync/client');
    vi.mocked(api).mockImplementation((async (path: string) =>
      path === '/api/v1/forge-accounts'
        ? { accounts: [account({}), account({ id: 'a2', name: 'Maison', icon: '🏡', kind: 'forgejo', base_url: 'https://git.example.org' })] }
        : { calendars: [{ id: 'f1', name: 'Concerts', icon: '🎸' }, { id: 'f2', name: 'Perso', icon: null }] }) as never);
    const { loadSources, lookOf } = await import('./sources.svelte');
    expect(lookOf('forge:a1')).toBeUndefined();
    await loadSources();
    expect(lookOf('forge:a1')).toEqual({ icon: '🐙', label: 'GitHub · alex' });
    expect(lookOf('forge:a2')).toEqual({ icon: '🏡', label: 'Maison' });
    expect(lookOf('cal:f1')).toEqual({ icon: '🎸', label: 'Concerts' });
    expect(lookOf('cal:f2')).toEqual({ icon: '📆', label: 'Perso' });

    // A new start, offline: the last names are still there.
    vi.resetModules();
    const again = await import('./sources.svelte');
    expect(again.lookOf('forge:a2')?.label).toBe('Maison');
  });

  it('keeps what it had when the server cannot be reached, or the storage is closed', async () => {
    const { api } = await import('./sync/client');
    vi.mocked(api).mockRejectedValue(new Error('offline'));
    const { loadSources, lookOf, sources } = await import('./sources.svelte');
    sources.looks = { 'cal:f1': { icon: '🎸', label: 'Concerts' } };
    await loadSources();
    expect(lookOf('cal:f1')?.label).toBe('Concerts');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('closed');
    });
    vi.mocked(api).mockResolvedValue({ accounts: [], calendars: [] } as never);
    await loadSources();
    expect(lookOf('cal:f1')).toBeUndefined();

    // One list missing keeps the other kind as it was.
    sources.looks = { 'cal:f1': { icon: '🎸', label: 'Concerts' }, 'forge:a1': { icon: '🐙', label: 'old' } };
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/api/v1/calendars') throw new Error('404');
      return { accounts: [account({ name: 'New' })] };
    }) as never);
    await loadSources();
    expect(lookOf('cal:f1')?.label).toBe('Concerts');
    expect(lookOf('forge:a1')?.label).toBe('New');
  });
});
