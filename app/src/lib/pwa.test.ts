import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A service worker in a given state, with the events the page listens to. */
class FakeWorker extends EventTarget {
  posted: unknown[] = [];
  constructor(public state: ServiceWorkerState) {
    super();
  }
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  active: FakeWorker | null = new FakeWorker('activated');
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  /** What the next update() finds on the server. */
  next: (() => void) | null = null;
  update = vi.fn(async () => {
    this.next?.();
    this.next = null;
  });
  unregister = vi.fn(async () => true);
}

/** A navigator with just what the module reads (the real one's properties cannot be set). */
function fakeNavigator(props: Record<string, unknown>) {
  return { language: 'en', userAgent: 'test', ...props };
}

let reg: FakeRegistration;
let container: EventTarget & {
  controller: object | null;
  register: ReturnType<typeof vi.fn>;
  getRegistrations: () => Promise<FakeRegistration[]>;
};
let reload: ReturnType<typeof vi.fn>;
let replace: ReturnType<typeof vi.fn>;
/** What the server's version.json holds; null: unreachable. "same" is replaced by the running build. */
let served: { version: string; commit: string } | 'same' | null;
let fetchMock: ReturnType<typeof vi.fn>;

async function load() {
  vi.resetModules();
  const pwa = await import('./pwa.svelte');
  const state = await import('./state.svelte');
  const { APP_VERSION } = await import('./db/store');
  const { i18n } = await import('./i18n/index.svelte');
  i18n.lang = 'en';
  return { ...pwa, APP_VERSION, toasts: state.toasts };
}

const NEWER = { version: '99.0.0', commit: 'abcdef0' };

beforeEach(() => {
  reg = new FakeRegistration();
  container = Object.assign(new EventTarget(), {
    controller: {},
    register: vi.fn(async () => reg),
    getRegistrations: async () => [reg],
  });
  reload = vi.fn();
  replace = vi.fn();
  vi.spyOn(history, 'replaceState').mockImplementation(() => {});
  vi.stubGlobal('navigator', fakeNavigator({ serviceWorker: container, onLine: true }));
  vi.stubGlobal('location', Object.assign(new URL('http://localhost/?r=123#/'), { reload, replace }));
  vi.stubGlobal('caches', { keys: async () => ['a', 'b'], delete: vi.fn(async () => true) });
  served = 'same';
  fetchMock = vi.fn(async () => {
    if (served === null) throw new TypeError('Failed to fetch');
    const pwa = await import('./pwa.svelte');
    const { APP_VERSION } = await import('./db/store');
    return Response.json(served === 'same' ? { version: APP_VERSION, commit: pwa.APP_COMMIT } : served);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('startUpdates', () => {
  it('registers the service worker and drops the cache-busting parameter', async () => {
    const m = await load();
    m.startUpdates();
    expect(history.replaceState).toHaveBeenCalledWith(history.state, '', 'http://localhost/#/');
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    expect(container.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
    expect(m.pwa.needRefresh).toBe(false);
  });

  it('offers a version installed during a previous visit, once', async () => {
    reg.waiting = new FakeWorker('installed');
    const m = await load();
    m.startUpdates();
    await vi.waitFor(() => expect(m.pwa.needRefresh).toBe(true));
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    expect(m.toasts.list.map((t) => t.text)).toEqual(['A new version of LifeLog is ready.']);

    // Its action activates the new version.
    m.toasts.list[0].action!.run();
    await vi.waitFor(() => expect(reg.waiting!.posted).toEqual([{ type: 'SKIP_WAITING' }]));
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalled();
  });

  it('offers a version found later', async () => {
    const m = await load();
    m.startUpdates();
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    const w = new FakeWorker('installing');
    reg.installing = w;
    reg.dispatchEvent(new Event('updatefound'));
    w.become('installed');
    expect(m.pwa.needRefresh).toBe(true);
  });

  it('checks again when the app comes back to the foreground', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const m = await load();
    m.startUpdates();
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalledTimes(1));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reg.update).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalledTimes(2));
  });

  it('does nothing without service workers', async () => {
    vi.stubGlobal('navigator', fakeNavigator({ onLine: true }));
    const m = await load();
    expect(() => m.startUpdates()).not.toThrow();
    expect(await m.check()).toBe('current');
  });

  it('survives a failed registration', async () => {
    container.register = vi.fn(async () => {
      throw new Error('insecure');
    });
    const m = await load();
    m.startUpdates();
    await new Promise((r) => setTimeout(r, 0));
    expect(m.pwa.needRefresh).toBe(false);
  });
});

describe('check', () => {
  async function started() {
    const m = await load();
    m.startUpdates();
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.pwa.checking).toBe(false));
    return m;
  }

  it('waits for a version still installing', async () => {
    const m = await started();
    const w = new FakeWorker('installing');
    reg.next = () => (reg.installing = w);
    const done = m.check();
    expect(m.pwa.checking).toBe(true);
    await vi.waitFor(() => expect(reg.update).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    reg.waiting = w;
    w.become('installed');
    expect(await done).toBe('ready');
    expect(m.pwa.checking).toBe(false);
  });

  it('says up to date when the server holds this very build', async () => {
    const m = await started();
    expect(await m.check()).toBe('current');
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/^\/version\.json\?t=\d+$/), {
      cache: 'no-store',
    });
  });

  it('says it is offline instead of up to date', async () => {
    const m = await started();
    (navigator as { onLine: boolean }).onLine = false;
    const calls = reg.update.mock.calls.length;
    expect(await m.check()).toBe('offline');
    expect(reg.update.mock.calls.length).toBe(calls);
  });

  it('says the check failed when neither the worker nor the version file loads', async () => {
    const m = await started();
    reg.update.mockRejectedValueOnce(new Error('unreachable'));
    served = null;
    expect(await m.check()).toBe('failed');
    expect(m.pwa.needRefresh).toBe(false);
  });

  it('trusts the worker when only the version file is missing', async () => {
    const m = await started();
    served = null;
    expect(await m.check()).toBe('current');
  });

  // Regression (0.4.0 app, 0.5.0 server, "up to date"): a page no worker controls (first launch,
  // or after a forced reload) never gets a waiting worker, since the new one activates at once.
  it('finds a newer build for a page no worker controls', async () => {
    container.controller = null;
    const m = await started();
    served = NEWER;
    reg.next = () => (reg.active = new FakeWorker('activated'));
    expect(await m.check()).toBe('ready');
    expect(m.pwa.needRefresh).toBe(true);
    expect(m.toasts.list.map((t) => t.text)).toEqual(['A new version of LifeLog is ready.']);
    await m.reloadNow();
    expect(reload).toHaveBeenCalled();
  });

  it('finds a newer build even when the worker update fails', async () => {
    container.controller = null;
    const m = await started();
    served = NEWER;
    reg.update.mockRejectedValueOnce(new Error('bad sw.js'));
    expect(await m.check()).toBe('ready');
  });

  it('offers a waiting worker of a page no worker controls once the server has it', async () => {
    container.controller = null;
    const w = new FakeWorker('installed');
    reg.waiting = w;
    const m = await started();
    expect(m.pwa.needRefresh).toBe(false);
    served = NEWER;
    expect(await m.check()).toBe('ready');
    // No controller to change: reload once the worker is active.
    await m.reloadNow();
    expect(w.posted).toEqual([{ type: 'SKIP_WAITING' }]);
    w.become('activated');
    expect(reload).toHaveBeenCalled();
  });

  // A controlled page with nothing waiting but a newer build: the install failed (precache
  // error, storage full). Only a forced reload gets it.
  it('says a newer build is stuck and offers to force it', async () => {
    const m = await started();
    served = NEWER;
    expect(await m.check()).toBe('stuck');
    expect(m.pwa.stuck).toBe('99.0.0');
    expect(m.pwa.needRefresh).toBe(false);
    expect(m.toasts.list.map((t) => t.text)).toEqual([
      'LifeLog 99.0.0 is on the server but could not be installed. Force the reload to get it.',
    ]);
    // Announced once.
    expect(await m.check()).toBe('stuck');
    expect(m.toasts.list).toHaveLength(1);

    vi.stubGlobal('confirm', () => false);
    m.toasts.list[0].action!.run();
    expect(replace).not.toHaveBeenCalled();
    vi.stubGlobal('confirm', () => true);
    m.toasts.list[0].action!.run();
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(reg.unregister).toHaveBeenCalled();
  });

  it('treats another commit of the same version as newer', async () => {
    const m = await started();
    served = { version: m.APP_VERSION, commit: 'f00f00f' };
    expect(await m.check()).toBe('stuck');
  });

  it('checks the version when a worker activates for a page it does not control', async () => {
    container.controller = null;
    const m = await started();
    served = NEWER;
    const w = new FakeWorker('installing');
    reg.installing = w;
    reg.dispatchEvent(new Event('updatefound'));
    reg.installing = null;
    reg.active = w;
    w.become('activated');
    await vi.waitFor(() => expect(m.pwa.needRefresh).toBe(true));
  });
});

describe('serverBuild', () => {
  it('reads the version file, and ignores anything else', async () => {
    const m = await load();
    served = NEWER;
    expect(await m.serverBuild()).toEqual(NEWER);
    fetchMock.mockResolvedValueOnce(Response.json({ version: 1 }));
    expect(await m.serverBuild()).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response('<!doctype html>', { status: 200 }));
    expect(await m.serverBuild()).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await m.serverBuild()).toBeNull();
  });

  it('compares version and commit with the running build', async () => {
    const m = await load();
    expect(m.isNewer({ version: m.APP_VERSION, commit: m.APP_COMMIT })).toBe(false);
    expect(m.isNewer({ version: '0.0.1', commit: m.APP_COMMIT })).toBe(true);
    expect(m.isNewer({ version: m.APP_VERSION, commit: 'other' })).toBe(true);
  });
});

describe('reloadNow and forceReload', () => {
  it('reloads straight away without a waiting version', async () => {
    const m = await load();
    await m.reloadNow();
    expect(reload).toHaveBeenCalled();
  });

  it('falls back on a plain reload when the new version does not take over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    reg.waiting = new FakeWorker('installed');
    const m = await load();
    m.startUpdates();
    await vi.waitFor(() => expect(m.pwa.needRefresh).toBe(true));
    await m.reloadNow();
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(reload).toHaveBeenCalled();
  });

  it('unregisters, empties the caches and reloads from the network', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(42);
    const m = await load();
    await m.forceReload();
    expect(reg.unregister).toHaveBeenCalled();
    expect((caches as unknown as { delete: ReturnType<typeof vi.fn> }).delete).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledWith('http://localhost/?r=42#/');
  });
});
