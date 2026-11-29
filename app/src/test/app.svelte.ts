/**
 * Renders the whole app on a hash route, over the fake database (and the fake server if one is
 * installed).
 *
 * Modules are not reloaded between tests (that would load a second Svelte runtime): the shared
 * state is put back by hand instead.
 */
import { render } from '@testing-library/svelte';
import { rawApi, resetDb } from './db';
import type { Api } from '../lib/db/api';
import App from '../App.svelte';
import * as state from '../lib/state.svelte';
import { sync } from '../lib/sync/sync.svelte';
import { router } from '../lib/router.svelte';
import { db } from '../lib/db/client';
import { i18n } from '../lib/i18n/index.svelte';

const freshSync = $state.snapshot(sync);

export interface LoadOptions {
  /** Puts data in the database before the app starts. */
  arrange?: (api: Api) => void | Promise<void>;
  /** The database could not be kept on the device. */
  storage?: Parameters<typeof resetDb>[0];
}

export async function loadApp(hash = '#/', opts: LoadOptions | LoadOptions['arrange'] = {}) {
  const { arrange, storage } = typeof opts === 'function' ? { arrange: opts, storage: undefined } : opts;
  // A `history.back()` of the previous test lands a moment later: let it land before starting.
  await new Promise((r) => setTimeout(r, 20));
  await resetDb(storage);
  await arrange?.(await rawApi());
  Object.assign(sync, structuredClone(freshSync));
  Object.assign(state.app, { ready: false, error: '', displaced: false, persistent: true, storageProblem: null });
  state.toasts.list = [];
  i18n.lang = 'en';
  goTo(hash);
  const result = render(App);
  return { ...result, ...state, sync, router, db };
}

/** Changes route the way a link does. */
export function goTo(hash: string) {
  history.replaceState(null, '', '/' + hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
