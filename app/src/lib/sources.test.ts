import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sync/client', () => ({ api: vi.fn() }));

/** A forge account as the server lists its connector accounts. */
const account = (over: { id?: string; name?: string; kind?: string; instance?: string }) => ({
  id: over.id ?? 'a1',
  name: over.name ?? 'GitHub · alex',
  settings: { kind: over.kind ?? 'github', instance: over.instance },
});

describe('sources', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });
  afterEach(() => vi.restoreAllMocks());

  it('overlays the look chosen for any source on what the server knows', async () => {
    const { api } = await import('./sync/client');
    vi.mocked(api).mockImplementation((async (path: string) =>
      path === '/api/v1/connectors/forge/accounts' ? { accounts: [account({})] } : { accounts: [] }) as never);
    const { db } = await import('./db/client');
    const calls: unknown[][] = [];
    let rows: { id: string; name: string | null; icon: string | null }[] = [];
    vi.spyOn(db, 'write').mockImplementation((async (_m: string, ...a: unknown[]) => {
      calls.push(a);
      rows = [
        ...rows.filter((r) => r.id !== a[0]),
        { id: String(a[0]), name: a[1] as string | null, icon: a[2] as string | null },
      ];
    }) as never);
    vi.spyOn(db, 'call').mockImplementation((async () => rows) as never);
    const { setLook, lookOf, chosenLook, loadSources } = await import('./sources.svelte');
    await loadSources();
    expect(lookOf('strava')).toBeUndefined();
    await setLook('strava', 'Sorties', '🚵');
    expect(lookOf('strava')).toEqual({ icon: '🚵', label: 'Sorties' });
    // Half-set: the icon only, the server's name stays.
    await setLook('forge:a1', '', '🏡');
    expect(lookOf('forge:a1')).toEqual({ icon: '🏡', label: 'GitHub · alex' });
    expect(chosenLook('forge:a1')).toEqual({ name: null, icon: '🏡' });
    // Both empty: back to the default.
    await setLook('strava', '', '');
    expect(lookOf('strava')).toBeUndefined();
    expect(calls[2]).toEqual(['strava', null, null]);
  });

  it('names the sources from the server, and keeps them for offline', async () => {
    const { api } = await import('./sync/client');
    vi.mocked(api).mockImplementation((async (path: string) =>
      path === '/api/v1/connectors/forge/accounts'
        ? {
            accounts: [
              account({}),
              account({ id: 'a2', name: 'Maison', kind: 'forgejo' }),
              account({ id: 'a3', name: 'GitLab · alex', kind: 'gitlab', instance: 'https://framagit.org' }),
            ],
          }
        : {
            accounts: [
              {
                id: 'c1',
                name: 'me · iCloud',
                links: [
                  { id: 'f1', settings: { name: 'Concerts' } },
                  { id: 'f2', settings: {} },
                ],
              },
            ],
          }) as never);
    const { loadSources, lookOf } = await import('./sources.svelte');
    expect(lookOf('forge:a1')).toBeUndefined();
    await loadSources();
    expect(lookOf('forge:a1')).toEqual({ icon: '🐙', label: 'GitHub · alex' });
    expect(lookOf('forge:a2')).toEqual({ icon: '🍵', label: 'Maison' });
    // Two accounts of one kind differ by their instance.
    expect(lookOf('forge:a3')?.label).toBe('GitLab · alex · framagit.org');
    expect(lookOf('cal:f1')).toEqual({ icon: '📆', label: 'Concerts' });
    expect(lookOf('cal:f2')).toEqual({ icon: '📆', label: 'me · iCloud' });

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
    vi.mocked(api).mockResolvedValue({ accounts: [] } as never);
    await loadSources();
    expect(lookOf('cal:f1')).toBeUndefined();

    // One list missing keeps the other kind as it was.
    sources.looks = { 'cal:f1': { icon: '🎸', label: 'Concerts' }, 'forge:a1': { icon: '🐙', label: 'old' } };
    vi.mocked(api).mockImplementation((async (path: string) => {
      if (path === '/api/v1/connectors/calendar/accounts') throw new Error('404');
      return { accounts: [account({ name: 'New' })] };
    }) as never);
    await loadSources();
    expect(lookOf('cal:f1')?.label).toBe('Concerts');
    expect(lookOf('forge:a1')?.label).toBe('New');
  });
});
