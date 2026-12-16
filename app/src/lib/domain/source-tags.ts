import type { Key } from '../i18n/fr';
/**
 * The data sources that tag the tiles they feed (see `Store.tagSources`): the tag's text key and the
 * default icon of the source. One place for the tag writer, the home chips and the Settings rows.
 */
export const SOURCE_TAGS = [
  { kind: 'health', icon: '❤️', tag: 'health.group' },
  { kind: 'strava', icon: '🟧', tag: 'strava.group' },
  { kind: 'lichess', icon: '♟️', tag: 'lichess.origin' },
  { kind: 'steam', icon: '🎮', tag: 'steam.origin' },
  { kind: 'forge', icon: '🧑‍💻', tag: 'forge.origin' },
] as const;

export type SourceTagKind = (typeof SOURCE_TAGS)[number]['kind'];

/** The default icon of a source that has a tag. */
export const sourceIcon = (kind: SourceTagKind): string => SOURCE_TAGS.find((s) => s.kind === kind)!.icon;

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
