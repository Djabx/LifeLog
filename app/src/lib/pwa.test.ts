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
let container: EventTarget & { controller: object | null; register: ReturnType<typeof vi.fn>; getRegistrations: () => Promise<FakeRegistration[]> };
let reload: ReturnType<typeof vi.fn>;
let replace: ReturnType<typeof vi.fn>;

async function load() {
  vi.resetModules();
  const pwa = await import('./pwa.svelte');
  const state = await import('./state.svelte');
  const { i18n } = await import('./i18n/index.svelte');
  i18n.lang = 'en';
  return { ...pwa, toasts: state.toasts };
}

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
    expect(await m.check()).toBe(false);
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
    expect(await done).toBe(true);
    expect(m.pwa.checking).toBe(false);
  });

  it('says up to date when nothing new', async () => {
    const m = await started();
    expect(await m.check()).toBe(false);
  });

  it('skips the check offline, and survives a failed one', async () => {
    const m = await started();
    reg.update.mockRejectedValueOnce(new Error('offline'));
    expect(await m.check()).toBe(false);
    (navigator as { onLine: boolean }).onLine = false;
    const calls = reg.update.mock.calls.length;
    expect(await m.check()).toBe(false);
    expect(reg.update.mock.calls.length).toBe(calls);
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
