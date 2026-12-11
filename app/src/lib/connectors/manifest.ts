/**
 * What every connector declares about itself, in `manifests/<id>.json`: the one description of a
 * source of entries; the server's tests read the same files. Nothing here
 * does any work: it says who the connector is, where it can run, how its entries are named and
 * how to recognise them again in `event.source`.
 */

export type Kind = 'live' | 'import';
export type Auth = 'none' | 'token' | 'basic' | 'url_secret' | 'file';
/** `append`: new things are added. `reconcile`: the source is the truth (updates, trash). `import`: a file read once, ids make it idempotent. */
export type Mode = 'append' | 'reconcile' | 'import';

export interface Where {
  server: boolean;
  browser: boolean;
}

/** How to tell, from the JSON in `event.source`, that an entry comes from a connector. */
export interface Match {
  /** Keys that must be present. */
  has?: string[];
  /** At least one of these keys must be present. */
  any?: string[];
  /** Keys that must be absent. */
  absent?: string[];
  /** Keys that must have exactly this value. */
  equals?: Record<string, string>;
  /** Keys that must not have this value. */
  differs?: Record<string, string>;
}

export interface Manifest {
  id: string;
  kinds: Kind[];
  icon: string;
  /** i18n key of the name shown for this source when the user did not name it (null: named per account). */
  origin: string | null;
  live?: Where;
  import?: Where;
  auth: Auth[];
  mode: Mode;
  schedule?: { interval_min: number; overlap: string | null };
  /** The namespace (`lifelog-lichess`…) + the parts, joined with newlines, hashed: the id of an entry (see `nameUuid`). */
  ids: { namespace: string; parts: string[]; uid_prefix?: string; epoch: boolean };
  source: { key: string; match: Match };
  /** The tag given to the trackers holding this source's entries (null: none). */
  tag: string | null;
  /** Two sources of one group seeing the same outing are merged; the higher rank keeps the entry. */
  dedupe: { group: string; rank: number } | null;
}

const modules = import.meta.glob<Manifest>('./manifests/*.json', { eager: true, import: 'default' });

/** Every connector, by id. */
export const MANIFESTS: Record<string, Manifest> = Object.fromEntries(Object.values(modules).map((m) => [m.id, m]));

/** Whether the JSON of an `event.source` matches. */
export function matches(m: Match, source: Record<string, unknown>): boolean {
  const present = (k: string) => source[k] !== undefined && source[k] !== null;
  return (
    (m.has ?? []).every(present) &&
    (!m.any || m.any.some(present)) &&
    (m.absent ?? []).every((k) => !present(k)) &&
    Object.entries(m.equals ?? {}).every(([k, v]) => source[k] === v) &&
    Object.entries(m.differs ?? {}).every(([k, v]) => source[k] !== v)
  );
}

/** The connectors whose `source` shape matches this entry source (exactly one for a well-formed one). */
export function connectorsOf(raw: string | null | undefined): Manifest[] {
  if (!raw) return [];
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!s || typeof s !== 'object') return [];
  return Object.values(MANIFESTS).filter((m) => matches(m.source.match, s as Record<string, unknown>));
}
