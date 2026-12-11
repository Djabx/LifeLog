import { fmtDateTime, t } from './i18n/index.svelte';
import type { StorageProblem } from './db/api';

const HOLDER_KEY = 'lifelog.dbHolder';

interface Holder {
  /** When the tab opened the database. */
  at: string;
  /** Opened from the installed app (home screen) rather than a browser tab. */
  installed: boolean;
}

const isInstalled = () =>
  matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Records which tab holds the database, to help find it if it does not hand it over (sleeping tab). */
export function rememberHolder() {
  try {
    localStorage.setItem(
      HOLDER_KEY,
      JSON.stringify({ at: new Date().toISOString(), installed: isInstalled() } satisfies Holder),
    );
  } catch {
    // storage unavailable: we will do without the hint
  }
}

function lastHolder(): Holder | null {
  try {
    const raw = localStorage.getItem(HOLDER_KEY);
    return raw ? (JSON.parse(raw) as Holder) : null;
  } catch {
    return null;
  }
}

/**
 * Warning when the database could not be opened on the device (it is then in memory).
 * On a server, with a signed-in account, entries still go to the server.
 */
export function memoryWarning(problem: StorageProblem | null, onServer: boolean): string {
  const host = location.host;
  if (problem?.issue !== 'locked')
    return t(onServer ? 'settings.storage.memoryServer' : 'settings.storage.memory', { host });
  return [t(onServer ? 'settings.storage.lockedServer' : 'settings.storage.locked', { host }), lockedHint()].join(' ');
}

/** Where to look for the tab that holds the database. */
function lockedHint(): string {
  const holder = lastHolder();
  const where = holder
    ? t(holder.installed ? 'storage.holder.installed' : 'storage.holder.tab', { at: fmtDateTime(holder.at) })
    : '';
  return [where, t('storage.holder.how', { host: location.host })].filter(Boolean).join(' ');
}
