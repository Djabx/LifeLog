/**
 * The name and icon of each source of entries (a forge account, a calendar), as the user
 * set them in the server's settings. Entries only say which source they come from, so the
 * journal and the statistics look the source up here. Kept on the device for offline use.
 */
import { readJson, writeJson } from './local-json';
import { t } from './i18n/index.svelte';
import { forgeIcon, forgeName, type ForgeAccount, type ForgeKind } from './forges';
import { api } from './sync/client';

export interface SourceLook {
  icon: string;
  label: string;
}


const KEY = 'lifelog.sources';

function cached(): Record<string, SourceLook> {
  return readJson(KEY, {});
}

export const sources = $state<{ looks: Record<string, SourceLook> }>({ looks: cached() });

const FILE_KEY = 'lifelog.sourceLooks';
/** The sources that are not accounts (Apple Health, Strava, Lichess): their look is chosen on this device. */
export const FILE_SOURCES = ['health', 'strava', 'trace', 'lichess'] as const;
const fileLooks = $state<{ looks: Record<string, Partial<SourceLook>> }>({ looks: readJson(FILE_KEY, {}) });

/** The name and icon the user chose for a source that is not an account; empty fields are unset. */
export function setFileLook(key: string, name: string, icon: string): void {
  const next = { ...fileLooks.looks };
  if (name || icon) next[key] = { ...(name ? { label: name } : {}), ...(icon ? { icon } : {}) };
  else delete next[key];
  fileLooks.looks = next;
  writeJson(FILE_KEY, next);
}
export const fileLookOf = (key: string): Partial<SourceLook> | undefined => fileLooks.looks[key];

/**
 * The look of a source (`forge:<account>`, `cal:<calendar>`, or `health`, `strava`…), if one was
 * chosen: by the server for accounts, on this device for the others. Half-set looks keep the default
 * for the missing part, which the caller does by reading `undefined` as « use the default ».
 */
export const lookOf = (key: string): SourceLook | undefined => {
  const mine = fileLooks.looks[key];
  if (mine) return { icon: mine.icon ?? '', label: mine.label ?? '' };
  return sources.looks[key];
};

/** Asks the server for the current names and icons. Silent when offline or without a server. */
export async function loadSources(): Promise<void> {
  const [a, c] = await Promise.allSettled([
    api<{ accounts: ForgeAccount[] }>('/api/v1/forge-accounts'),
    api<{ calendars: { id: string; name: string; icon: string | null }[] }>('/api/v1/calendars'),
  ]);
  // A list that could not be read (offline, or not on this server) keeps what we had.
  const keep = (prefix: string) => Object.fromEntries(Object.entries(sources.looks).filter(([k]) => k.startsWith(prefix)));
  const looks: Record<string, SourceLook> = {
    ...(a.status === 'fulfilled' ? {} : keep('forge:')),
    ...(c.status === 'fulfilled' ? {} : keep('cal:')),
  };
  if (a.status === 'fulfilled') for (const x of a.value.accounts) looks[`forge:${x.id}`] = { icon: forgeIcon(x), label: forgeName(x, t(`forge.kind.${x.kind as ForgeKind}`)) };
  if (c.status === 'fulfilled') for (const f of c.value.calendars) looks[`cal:${f.id}`] = { icon: f.icon?.trim() || '📆', label: f.name };
  if (a.status === 'rejected' && c.status === 'rejected') return;
  sources.looks = looks;
  writeJson(KEY, looks);
}
