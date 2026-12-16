import { MANIFESTS, byPriority } from '../connectors/manifest';
import type { Key } from '../i18n/fr';
/**
 * The data sources that tag the tiles they feed (see `Store.tagSources`), read from the manifests:
 * a connector with a `tag` gives its tiles a tag named like its origin, and shows its icon. One
 * place for the tag writer, the home chips and the Settings rows; the core names no connector.
 */
export const SOURCE_TAGS: { kind: string; icon: string; tag: Key }[] = byPriority()
  .filter((m) => m.tag && m.origin)
  .map((m) => ({ kind: m.id, icon: m.icon, tag: m.origin as Key }));

export type SourceTagKind = string;

/** The default icon of a connector's source (its manifest's). */
export const sourceIcon = (kind: SourceTagKind): string => MANIFESTS[kind]?.icon ?? '';

/**
 * The source a tag stands for, or null for a plain tag. `text` translates a tag key.
 */
export function sourceOfTag(tag: string, text: (key: Key) => string): (typeof SOURCE_TAGS)[number] | null {
  const lower = tag.toLowerCase();
  return SOURCE_TAGS.find((s) => text(s.tag).toLowerCase() === lower) ?? null;
}

/** The icon shown on a tag's chip: the source's (as chosen by the user, else its default), nothing for a plain tag. */
export function tagIcon(
  tag: string,
  text: (key: Key) => string,
  look: (kind: string) => { icon?: string } | undefined,
): string {
  const s = sourceOfTag(tag, text);
  return s ? look(s.kind)?.icon || s.icon : '';
}
