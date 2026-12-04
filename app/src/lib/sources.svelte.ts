/**
 * The name and icon of each source of entries (a forge account, a calendar), as the user
 * set them in the server's settings. Entries only say which source they come from, so the
 * journal and the statistics look the source up here. Kept on the device for offline use.
 */
import { t } from './i18n/index.svelte';
import { forgeIcon, forgeName, type ForgeAccount, type ForgeKind } from './forges';
import { api } from './sync/client';

export interface SourceLook {
  icon: string;
  label: string;
}

const KEY = 'lifelog.sources';

function cached(): Record<string, SourceLook> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export const sources = $state<{ looks: Record<string, SourceLook> }>({ looks: cached() });

/** The look of a source (`forge:<account>` or `cal:<calendar>`), if the server told us. */
export const lookOf = (key: string): SourceLook | undefined => sources.looks[key];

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
  try {
    localStorage.setItem(KEY, JSON.stringify(looks));
  } catch {
    /* private mode: the names are fetched again next time */
  }
}
