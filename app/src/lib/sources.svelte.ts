/**
 * The name and icon of each source of entries (a forge account, a calendar), as the user
 * set them in the server's settings. Entries only say which source they come from, so the
 * journal and the statistics look the source up here. Kept on the device for offline use.
 */
import { db } from './db/client';
import { readJson, writeJson } from './local-json';
import { t } from './i18n/index.svelte';
import { FORGE_ICONS, type ForgeKind } from './forges';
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

/** What the user chose for each source (a synced table: the same everywhere, with or without a server). */
const chosen = $state<{ looks: Record<string, { name: string | null; icon: string | null }> }>({ looks: {} });

/** Reads the chosen names and icons from the local database. */
export async function loadLooks(): Promise<void> {
  const rows = await db.call('sourceLooks');
  chosen.looks = Object.fromEntries(rows.map((r) => [r.id, { name: r.name, icon: r.icon }]));
}

/** Sets the name and icon of any source (`hand`, `health`, `strava`, `lichess`, `forge:<id>`, `cal:<id>`…); empty means the default. */
export async function setLook(key: string, name: string, icon: string): Promise<void> {
  await db.write('setSourceLook', key, name || null, icon || null);
  await loadLooks();
}

/** What the user typed for a source, to fill the form (nothing when the defaults apply). */
export const chosenLook = (key: string): { name: string | null; icon: string | null } | undefined => chosen.looks[key];

/**
 * The look of a source: what the user chose, over what the server knows of an account or a calendar
 * (`forge:<account>`, `cal:<link>`). An empty part keeps the default, which the caller supplies.
 */
export const lookOf = (key: string): SourceLook | undefined => {
  const base = sources.looks[key];
  const mine = chosen.looks[key];
  if (!mine || (!mine.name && !mine.icon)) return base;
  return { icon: mine.icon || base?.icon || '', label: mine.name || base?.label || '' };
};

/** Asks the server for the current names and icons. Silent when offline or without a server. */
export async function loadSources(): Promise<void> {
  const [a, c] = await Promise.allSettled([
    api<{ accounts: { id: string; name: string; settings: { kind?: ForgeKind } }[] }>(
      '/api/v1/connectors/forge/accounts',
    ),
    api<{ accounts: { id: string; name: string; links: { id: string; settings: { name?: string | null } }[] }[] }>(
      '/api/v1/connectors/calendar/accounts',
    ),
  ]);
  // A list that could not be read (offline, or not on this server) keeps what we had.
  const keep = (prefix: string) =>
    Object.fromEntries(Object.entries(sources.looks).filter(([k]) => k.startsWith(prefix)));
  const looks: Record<string, SourceLook> = {
    ...(a.status === 'fulfilled' ? {} : keep('forge:')),
    ...(c.status === 'fulfilled' ? {} : keep('cal:')),
  };
  if (a.status === 'fulfilled')
    for (const x of a.value.accounts)
      looks[`forge:${x.id}`] = { icon: FORGE_ICONS[x.settings.kind ?? 'github'] ?? '🧑‍💻', label: x.name };
  if (c.status === 'fulfilled')
    for (const x of c.value.accounts)
      for (const l of x.links) looks[`cal:${l.id}`] = { icon: '📆', label: l.settings.name || x.name };
  if (a.status === 'rejected' && c.status === 'rejected') return;
  sources.looks = looks;
  writeJson(KEY, looks);
}
