import type { Manifest } from './manifest';

/** What tells an account apart from the others of its connector, from its settings (`https://framagit.org/` → `framagit.org`). */
export function detailOf(
  m: Manifest,
  settings: Record<string, unknown> | undefined,
): { text: string; href: string | null } | null {
  const raw = m.account_detail ? settings?.[m.account_detail] : null;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const v = raw.trim();
  const href = /^https?:\/\//i.test(v) ? v : null;
  return { text: v.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, ''), href };
}
