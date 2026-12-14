import { connectorsOf } from './connectors/manifest';

/**
 * A group of entries of the same origin, read from `event.source` without any label: the
 * connector, and the account or calendar for those that have several (`source.per` in its manifest). The worker counts and
 * filters entries by group (ADR 0002); the page names a group from one of its entries
 * (`originOf`), and several groups may share an origin (the types of Apple Health).
 * `''` for an entry typed by hand.
 */
export function originGroup(source: string | null | undefined): string {
  if (!source) return '';
  const m = connectorsOf(source)[0];
  if (!m) return '';
  let s: Record<string, unknown> | null = null;
  try {
    s = JSON.parse(source) as Record<string, unknown>;
  } catch {
    return '';
  }
  // The fields that tell the connector's sources apart come from its manifest (`source.per`).
  const who = s && typeof s === 'object' ? (m.source.per ?? []).map((k) => s[k]).find((v) => v != null) : undefined;
  return `${m.id}:${typeof who === 'string' || typeof who === 'number' ? who : ''}`;
}
