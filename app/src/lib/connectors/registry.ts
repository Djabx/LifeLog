import type { Component } from 'svelte';
import type { Tile } from '../types';
import type { Key } from '../i18n/fr';
import { webAddress } from './detail';

/** The arguments an entry id is computed from (see `ids` in the manifest and the shared fixtures). */
export type IdArgs = Record<string, string | number | null>;

/** A link worked out from the values of a form (`link.hook` in a manifest). */
export interface HookLink {
  url: string | null;
  /** Values for the `{…}` of the link's label. */
  args?: Record<string, string>;
}

/** Translates a key of the connector's own strings, with the values its `{…}` ask for. */
export type OriginText = (key: string, args?: Record<string, string | number>) => string;

/** What a connector adds to the app, on top of its manifest: `connectors/<id>/app/index.ts`. */
export interface ConnectorApp {
  /** A file the user picks in Settings > Import, read by a screen of this connector. */
  fileImport?: {
    /**
     * How sure the connector is that the file is its own: 0 = not mine, higher wins.
     * `entries` is the content of a zip (`null` when it could not be read), empty for anything else.
     */
    claims(kind: 'zip' | 'xml', entries: { name: string }[] | null): number;
    /** The screen that runs the import. */
    Screen: Component<{ file: File; onclose: () => void }>;
    /** Said when there is no server to run it on. */
    needsServer: Key;
  };
  /** What the connector knows of an entry it brought, read from `event.source`. */
  eventSource?: {
    /** `null` when the entry is not this connector's. `key` is the same for every entry of the same origin;
     * `perSource`: each source (a calendar, a forge account) has its own key, label and optional icon, instead of one for the whole connector. */
    read(
      raw: string | null | undefined,
      /** `text` translates the connector's own strings (« GitHub » for the kind of an account). */
      ctx?: { text: OriginText },
    ): { key: string; name: string; icon?: string; datesLocked?: boolean; perSource?: boolean } | null;
    /** The banner shown on such an entry (receives the origin's name); none for a connector that shows none. */
    banner?: Key;
    /** Where the entry comes from, in the connector's words (a commit: its id, its repository and a link). */
    provenance?(
      raw: string | null | undefined,
      ctx: { text: OriginText },
    ): { line: string; url?: string | null; urlLabel?: string } | null;
  };
  /** Links a manifest's form asks for by name (`link.hook`), worked out from what is typed. */
  linkHooks?: Record<string, (values: Record<string, string | boolean>) => HookLink>;
  /** Transforms a manifest's `submit.body` asks for by name (`field|transform`). */
  transforms?: Record<string, (value: string) => string>;
  /** What a tile's form adds under this connector's source button, besides the links its manifest describes. */
  sourcePanel?: Component<{ tile: Tile; onlinked?: () => void }, { finish(): Promise<boolean> }>;
  /** An account this device reads on its own, without a server (Lichess): shown in Settings > accounts. */
  soloAccount?: {
    Panel: Component<{ onchange: (hasAccount: boolean) => void }>;
    /** Whether an account is already set on this device. */
    has(): boolean;
    icon: string;
    title: Key;
    help: Key;
  };
  /** Computes the id of an entry of this connector, as the manifest and the server do. */
  eventId?(args: IdArgs): Promise<string>;
}

const modules = import.meta.glob<{ default: ConnectorApp }>('../../../../connectors/*/app/index.ts', { eager: true });

/** The app part of every connector that has one, by connector id: the core never names a connector. */
export const APPS: Record<string, ConnectorApp> = Object.fromEntries(
  Object.entries(modules).map(([path, m]) => [path.split('/').slice(-3)[0], m.default]),
);

/** The connector that wants a file the most (`undefined`: none does). */
export function importerOf(kind: 'zip' | 'xml', entries: { name: string }[] | null) {
  let best: { id: string; claim: number } | undefined;
  for (const [id, a] of Object.entries(APPS)) {
    const claim = a.fileImport?.claims(kind, entries) ?? 0;
    if (claim > (best?.claim ?? 0)) best = { id, claim };
  }
  return best ? { id: best.id, ...APPS[best.id].fileImport! } : undefined;
}

/** What a connector says of where an entry comes from. The link is as an import or a sync brought it: only a web address is kept. */
function provenanceOf(es: NonNullable<ConnectorApp['eventSource']>, raw: string | null | undefined, text: OriginText) {
  const p = es.provenance?.(raw, { text });
  return p ? { ...p, url: webAddress(p.url) } : null;
}

/** The connector that brought an entry, with what it knows of it (`undefined`: none, e.g. typed by hand). */
export function sourceOf(raw: string | null | undefined, text?: OriginText) {
  for (const [id, a] of Object.entries(APPS)) {
    const es = a.eventSource;
    const found = es?.read(raw);
    if (es && found) return { id, ...found, banner: es.banner, provenance: text ? provenanceOf(es, raw, text) : null };
  }
  return undefined;
}
