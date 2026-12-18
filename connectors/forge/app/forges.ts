/**
 * What the app knows of forges (GitHub, GitLab, Forgejo): their kinds and icons, how to write an
 * instance address, where to make a token, how a commit event looks.
 */

export type ForgeKind = 'github' | 'gitlab' | 'forgejo';
export const FORGE_KINDS: ForgeKind[] = ['github', 'gitlab', 'forgejo'];

/** Where a commit entry comes from (its `source`). */
export interface CommitSource {
  forge: string;
  /** The instance the commit was read from (`framagit.org`); absent on older entries. */
  host?: string;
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

export const FORGE_ICONS: Record<ForgeKind, string> = {
  github: '🐙',
  gitlab: '🦊',
  forgejo: '🍵',
};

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

/** The short form of a commit id. */
export const shortSha = (sha: string) => sha.slice(0, 7);
