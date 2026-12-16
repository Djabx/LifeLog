/**
 * The name and icon of each source of entries (a forge account, a calendar), as the user
 * set them in the server's settings. Entries only say which source they come from, so the
 * journal and the statistics look the source up here. Kept on the device for offline use.
 */
import { accountIcon, detailOf } from './connectors/detail';
import { accountConnectors } from './connectors/manifest';
import { db } from './db/client';
import { readJson, writeJson } from './local-json';
import { t } from './i18n/index.svelte';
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

/**
 * Asks the server for the current names and icons of the sources of every connector whose entries
 * name their account or calendar (the manifest's `source.key`: `<account>` is the account's id,
 * any other placeholder the id of one of its links). Silent when offline or without a server.
 */
export async function loadSources(): Promise<void> {
  const named = accountConnectors().filter((m) => m.source.key.includes('<'));
  const got = await Promise.allSettled(
    named.map((m) => api<{ accounts: Account[] }>(`/api/v1/connectors/${m.id}/accounts`)),
  );
  // A list that could not be read (offline, or not on this server) keeps what we had.
  const looks: Record<string, SourceLook> = {};
  named.forEach((m, i) => {
    const r = got[i];
    const prefix = m.source.key.replace(/<[a-z]+>/, '');
    if (r.status !== 'fulfilled') {
      for (const [k, v] of Object.entries(sources.looks)) if (k.startsWith(prefix)) looks[k] = v;
      return;
    }
    for (const x of r.value.accounts) {
      if (m.source.key.includes('<account>')) {
        // Two accounts of one kind differ by their instance (« GitLab · Djabx · framagit.org »).
        const label = [x.name, detailOf(m, x.settings)?.text].filter(Boolean).join(' · ');
        looks[m.source.key.replace('<account>', x.id)] = { icon: accountIcon(m, x.settings), label };
      } else
        for (const l of x.links ?? [])
          looks[m.source.key.replace(/<[a-z]+>/, l.id)] = { icon: m.icon, label: l.settings?.name || x.name };
    }
  });
  if (got.every((r) => r.status === 'rejected')) return;
  sources.looks = looks;
  writeJson(KEY, looks);
}

interface Account {
  id: string;
  name: string;
  settings?: Record<string, unknown>;
  links?: { id: string; settings?: { name?: string | null } }[];
}
