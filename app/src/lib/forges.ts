/**
 * Forge accounts (set once in the general settings) and their links to trackers: the server
 * turns each commit of the user into an entry (server mode).
 */

export type ForgeKind = 'github' | 'gitlab' | 'forgejo';
export const FORGE_KINDS: ForgeKind[] = ['github', 'gitlab', 'forgejo'];

/** A forge account of the user, with a token kept on the server. */
export interface ForgeAccount {
  id: string;
  kind: ForgeKind;
  /** The instance, e.g. https://github.com or https://git.example.org. */
  base_url: string;
  login: string;
  /** Addresses the forge knows for the account. */
  emails: string[];
  /** The name the user gave it, shown instead of « GitHub · alex ». */
  name: string | null;
  /** The icon the user gave it, shown on its entries. */
  icon: string | null;
  created_at: string;
}

/** A forge account feeding a tracker. */
export interface ForgeLink {
  id: string;
  tracker_id: string;
  account_id: string;
  kind: ForgeKind;
  /** The instance, e.g. https://github.com or https://git.example.org. */
  base_url: string;
  login: string;
  /** Name and icon of the account. */
  name: string | null;
  icon: string | null;
  /** Author addresses that count as the user's. */
  emails: string[];
  /** Where the history starts, null for all of it. */
  since: string | null;
  created_at: string;
  last_sync_at: string | null;
  last_error: string | null;
  stats: { repos: number; mine: number; added: number; erased?: number } | null;
  /** A reading is running on the server. */
  syncing: boolean;
}

/** Where a commit entry comes from (its `source`). */
export interface CommitSource {
  forge: string;
  repo: string;
  sha: string;
  url: string | null;
  note: string;
}

export function readCommitSource(raw: string | null | undefined): CommitSource | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    return s && typeof s === 'object' && typeof s.sha === 'string' && typeof s.repo === 'string'
      ? (s as CommitSource)
      : null;
  } catch {
    return null;
  }
}

export const FORGE_ICONS: Record<ForgeKind, string> = { github: '🐙', gitlab: '🦊', forgejo: '🍵' };

/** The instance a kind starts with (Forgejo has none: it is always self-hosted). */
export function defaultInstance(kind: ForgeKind): string {
  return kind === 'github' ? 'https://github.com' : kind === 'gitlab' ? 'https://gitlab.com' : '';
}

/** `https://git.example.org/` → `git.example.org`. */
export function host(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

/** The instance as the server expects it: `git.example.org` becomes `https://git.example.org`. */
export function normalizeInstance(url: string): string {
  const u = url.trim().replace(/\/+$/, '');
  if (!u) return '';
  return /^[a-z]+:\/\//i.test(u) ? u : `https://${u}`;
}

/**
 * The page where the user makes a read-only token, already filled in where the forge allows
 * it. Null when the instance is not known yet.
 */
export function tokenPage(kind: ForgeKind, instance: string): string | null {
  const base = normalizeInstance(instance || defaultInstance(kind));
  if (!base) return null;
  switch (kind) {
    case 'github':
      return host(base) === 'github.com'
        ? 'https://github.com/settings/personal-access-tokens/new?name=LifeLog&description=Commits%20in%20LifeLog&contents=read'
        : `${base}/settings/tokens/new?description=LifeLog&scopes=repo`;
    case 'gitlab':
      return `${base}/-/user_settings/personal_access_tokens?name=LifeLog&scopes=read_api`;
    case 'forgejo':
      return `${base}/user/settings/applications`;
  }
}

/** The links of one tracker. */
export function trackerForges(all: ForgeLink[], trackerId: string): ForgeLink[] {
  return all.filter((a) => a.tracker_id === trackerId);
}

/** How an account is named when the user did not name it: « GitHub · alex » or « git.example.org · alex ». */
export function forgeDefaultName(a: Pick<ForgeAccount, 'kind' | 'base_url' | 'login'>, kindLabel: string): string {
  const h = host(a.base_url);
  const where = h === host(defaultInstance(a.kind)) ? kindLabel : h;
  return `${where} · ${a.login}`;
}

/** The name of an account in a list: the one the user gave it, else its default one. */
export function forgeName(
  a: Pick<ForgeAccount, 'kind' | 'base_url' | 'login'> & { name?: string | null },
  kindLabel: string,
): string {
  return a.name?.trim() || forgeDefaultName(a, kindLabel);
}

/** The icon of an account: the one the user gave it, else its forge's. */
export function forgeIcon(a: Pick<ForgeAccount, 'kind'> & { icon?: string | null }): string {
  return a.icon?.trim() || FORGE_ICONS[a.kind];
}

/** The first day of the current year, at midnight (local), as the date field shows it. */
export function startOfYear(now: number): string {
  return `${new Date(now).getFullYear()}-01-01`;
}

/** A `YYYY-MM-DD` day as the server expects it: that local midnight, in RFC 3339. */
export function dayStart(day: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toISOString();
}

/** The short form of a commit id. */
export const shortSha = (sha: string) => sha.slice(0, 7);
