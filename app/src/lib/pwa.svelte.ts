/** Service worker updates.

    An installed PWA (iOS above all) is rarely reloaded: it resumes from memory, so the browser
    almost never checks for a new service worker on its own. We check on launch, each time the app
    comes back to the foreground, and every hour, then offer a reload instead of forcing it (a reload
    in the middle of an entry would lose it).

    The service worker alone cannot tell whether this page runs the latest version: a page that
    no service worker controls (the first launch after an install or after `forceReload`, which
    an iOS app can stay on for days) never gets a "waiting" worker, because a new worker with no
    page to wait for activates at once. A failed install (precaching error, full storage) leaves
    nothing waiting either. So each check also reads `version.json`, written by the build and
    never precached, and compares it with the version this page was built from.

    Local data lives in OPFS (SQLite) and the session in a cookie: neither is touched here. Only the
    Cache Storage (app files) is cleared by `forceReload`. */
import { confirmAction } from './confirm.svelte';
import { APP_VERSION } from './db/store';
import { t } from './i18n/index.svelte';
import { toast } from './state.svelte';

declare const __LIFELOG_COMMIT__: string;

/** Short hash of the commit the app was built from ("dev" outside a build). */
export const APP_COMMIT: string = typeof __LIFELOG_COMMIT__ !== 'undefined' ? __LIFELOG_COMMIT__ : 'dev';

const HOUR = 60 * 60 * 1000;

export const pwa = $state({
  /** A new version is installed and waiting for a reload. */
  needRefresh: false,
  /** A newer version is on the server but could not be installed: only `forceReload` gets it. */
  stuck: null as string | null,
  checking: false,
});

/** Result of a check: `ready` a reload brings the new version, `stuck` it is on the server but
    did not install, `offline` / `failed` nothing could be checked. */
export type CheckResult = 'current' | 'ready' | 'stuck' | 'offline' | 'failed';

/** The build the server holds, from `version.json`. */
export interface Build {
  version: string;
  commit: string;
}

let registration: ServiceWorkerRegistration | undefined;
let lastCheck = 0;
let announced = false;
let announcedStuck = false;

export function startUpdates() {
  // Drop the cache-busting parameter left by forceReload.
  const url = new URL(location.href);
  if (url.searchParams.has('r')) {
    url.searchParams.delete('r');
    history.replaceState(history.state, '', url.toString());
  }
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, updateViaCache: 'none' })
    .then((r) => {
      registration = r;
      // A version already installed during a previous visit.
      if (r.waiting && navigator.serviceWorker.controller) needRefresh();
      r.addEventListener('updatefound', () => {
        const w = r.installing;
        // No controller: first install, nothing to replace.
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) needRefresh();
          // Not controlled: it activates without waiting, only the version file tells if it is newer.
          if (w.state === 'activated' && !navigator.serviceWorker.controller) void check();
        });
      });
      void check();
      setInterval(() => void check(), HOUR);
    })
    .catch(() => {});
  document.addEventListener('visibilitychange', () => {
    // Back to the foreground: a cheap request, at most every 5 minutes.
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > 5 * 60 * 1000) void check();
  });
}

function needRefresh() {
  pwa.needRefresh = true;
  if (announced) return;
  announced = true;
  toast(t('update.available'), { icon: '✨', action: { label: t('update.reload'), run: () => void reloadNow() } }, 0);
}

/** The build the server holds, or null when it cannot be read (offline, dev server). */
export async function serverBuild(): Promise<Build | null> {
  try {
    // no-store and a unique URL: neither the HTTP cache nor the service worker may answer.
    const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const b = (await res.json()) as Partial<Build>;
    return typeof b.version === 'string' && typeof b.commit === 'string'
      ? { version: b.version, commit: b.commit }
      : null;
  } catch {
    return null;
  }
}

/** Whether the server's build differs from the one running in this page. */
export function isNewer(b: Build): boolean {
  return b.version !== APP_VERSION || b.commit !== APP_COMMIT;
}

/** Asks the browser to fetch the service worker again, then compares this page's version with
    the server's. */
export async function check(): Promise<CheckResult> {
  if (!navigator.onLine) return pwa.needRefresh ? 'ready' : 'offline';
  if (!registration) return pwa.needRefresh ? 'ready' : 'current';
  lastCheck = Date.now();
  pwa.checking = true;
  try {
    let updated = true;
    try {
      await registration.update();
      // The new worker may still be installing: wait for it (precaching can take a few seconds).
      const installing = registration.installing;
      if (installing && installing.state === 'installing') {
        await new Promise<void>((resolve) => {
          const done = () => installing.state !== 'installing' && resolve();
          installing.addEventListener('statechange', done);
          setTimeout(resolve, 30_000);
        });
      }
    } catch {
      // Server unreachable, or a sw.js that does not load: the version file still tells.
      updated = false;
    }
    if (registration.waiting && navigator.serviceWorker.controller) {
      needRefresh();
      return 'ready';
    }
    const build = await serverBuild();
    if (!build) return pwa.needRefresh ? 'ready' : updated ? 'current' : 'failed';
    if (!isNewer(build)) return 'current';
    // Without a controller, the new worker is already active (or waiting with no page to wait
    // for): a reload is enough.
    if (registration.waiting || !navigator.serviceWorker.controller) {
      needRefresh();
      return 'ready';
    }
    // Still controlled by the old worker with nothing waiting: the new one failed to install.
    stuck(build.version);
    return 'stuck';
  } finally {
    pwa.checking = false;
  }
}

function stuck(version: string) {
  pwa.stuck = version;
  if (announcedStuck) return;
  announcedStuck = true;
  toast(
    t('update.stuck', { v: version }),
    {
      icon: '⚠️',
      action: {
        label: t('update.forceShort'),
        run: () =>
          void confirmAction(t('update.forceConfirm'), t('update.forceShort'), false).then((ok) => {
            if (ok) void forceReload();
          }),
      },
    },
    0,
  );
}

/** Activates the waiting version and reloads the page. */
export async function reloadNow() {
  const waiting = registration?.waiting;
  if (!waiting) return location.reload();
  // Reload once the new worker controls the page (the generated worker skips waiting on this
  // message), or once it is active for a page it does not control.
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waiting.addEventListener('statechange', () => waiting.state === 'activated' && location.reload());
  waiting.postMessage({ type: 'SKIP_WAITING' });
  setTimeout(() => location.reload(), 3000);
}

/** Last resort: unregisters the service worker, empties the app file caches and reloads from the
    network. Local data (OPFS, cookies, localStorage) stays. */
export async function forceReload() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
    if ('caches' in self) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } finally {
    // Cache-busting query so that no HTTP cache answers for the page itself.
    const url = new URL(location.href);
    url.searchParams.set('r', String(Date.now()));
    location.replace(url.toString());
  }
}
