import type { Manifest } from './manifest';

/** An address that can be a link: `http(s)` only, never `javascript:` or another scheme. */
export function webAddress(v: unknown): string | null {
  return typeof v === 'string' && /^https?:\/\//i.test(v) ? v : null;
}

/** What tells an account apart from the others of its connector, from its settings (`https://framagit.org/` → `framagit.org`). */
export function detailOf(
  m: Manifest,
  settings: Record<string, unknown> | undefined,
): { text: string; href: string | null } | null {
  const raw = m.account_detail ? settings?.[m.account_detail] : null;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const v = raw.trim();
  return { text: v.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, ''), href: webAddress(v) };
}

/** The icon of an account: the one of the button picked in its form (a forge's kind), else the connector's. */
export function accountIcon(m: Manifest, settings: Record<string, unknown> | undefined): string {
  for (const f of m.form?.fields ?? []) {
    if (f.type !== 'choice') continue;
    const o = f.options?.find((x) => x.value === settings?.[f.key]);
    if (o?.icon) return o.icon;
  }
  return m.icon;
}
