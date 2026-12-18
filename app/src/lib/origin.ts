/**
 * Where an entry comes from: typed by hand, read from an account or a file by a connector. Each origin has a stable key, so the calendar view can filter on it.
 */
import { connectorsOf, MANIFESTS, type Manifest } from './connectors/manifest';
import { t } from './i18n/index.svelte';
import type { Key } from './i18n/fr';
import { APPS, type OriginText } from './connectors/registry';
import type { LifeEvent } from './types';

/** The strings of the connectors (a kind of account, a commit's line), translated for the current language. */
export const connectorText: OriginText = (key, args) => t(key as Key, args);

export interface Origin {
  /** Same key for every entry of the same origin. */
  key: string;
  icon: string;
  /** « GitHub · alex », « Perso » or « Saisie à la main ». */
  label: string;
}

export const HAND: Origin = { key: 'hand', icon: '✍️', label: '' };
/** The origin of a source that has no account to tell apart (Apple Health, Strava, Lichess, a GPS file): what its manifest says. */
const fixed = (m: Manifest): Origin => ({
  key: m.source.key,
  icon: m.icon,
  label: m.origin ? t(m.origin as 'health.origin') : '',
});

/**
 * `text` translates a connector's own strings (a kind of account: « GitHub »). `look` gives the name and icon the user chose
 * for a source (by its key), which win over the ones read from the entry.
 */
export function originsOf(
  e: Pick<LifeEvent, 'source'>,
  text: OriginText,
  look?: (key: string) => { icon: string; label: string } | undefined,
): Origin[] {
  const o = read(e, text);
  const style = (x: Origin): Origin => {
    const chosen = look?.(x.key);
    return chosen ? { key: x.key, icon: chosen.icon || x.icon, label: chosen.label || x.label } : x;
  };
  return [o, ...alsoOf(e, o.key)].map(style);
}

/** The origins of an entry as one: the first one's key, the names joined when a second source saw it too. */
export function originOf(
  e: Pick<LifeEvent, 'source'>,
  text: OriginText,
  look?: (key: string) => { icon: string; label: string } | undefined,
): Origin {
  const all = originsOf(e, text, look);
  if (all.length === 1) return all[0];
  return { key: all[0].key, icon: all.map((x) => x.icon).join(''), label: all.map((x) => x.label).join(' + ') };
}

/** The server merges the same outing brought by two sources: the entry keeps the other one in `also`. */
function alsoOf(e: Pick<LifeEvent, 'source'>, primary: string): Origin[] {
  let also: unknown;
  try {
    also = (JSON.parse(e.source ?? '') as { also?: unknown }).also;
  } catch {
    return [];
  }
  if (!Array.isArray(also)) return [];
  const seen = new Set([primary]);
  const out: Origin[] = [];
  for (const k of also) {
    // Only the sources that merge duplicates can be named in `also` (a stray key is ignored).
    const m = typeof k === 'string' ? MANIFESTS[k] : undefined;
    const x = m?.dedupe ? fixed(m) : null;
    if (x && !seen.has(x.key)) {
      seen.add(x.key);
      out.push(x);
    }
  }
  return out;
}

function read(e: Pick<LifeEvent, 'source'>, text: OriginText): Origin {
  if (!e.source) return HAND;
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(e.source);
  } catch {
    return HAND;
  }
  if (!s || typeof s !== 'object') return HAND;
  const m = connectorsOf(e.source)[0];
  if (!m) return HAND;
  const known = APPS[m.id]?.eventSource?.read(e.source, { text });
  if (known === null) return HAND;
  if (known?.perSource) return { key: known.key, icon: known.icon ?? m.icon, label: known.name };
  return fixed(m);
}

/** The labels of where a tile's entries come from (« Apple Santé », « GitHub · alex »…), hand-typed ones left out. */
export function originLabels(
  events: readonly Pick<LifeEvent, 'source'>[],
  text: OriginText,
  look?: (key: string) => { icon: string; label: string } | undefined,
): string[] {
  const seen = new Map<string, string>();
  for (const e of events) {
    if (!e.source) continue;
    const o = originOf(e, text, look);
    if (o.key !== HAND.key && !seen.has(o.key)) seen.set(o.key, o.label);
  }
  return [...seen.values()].filter(Boolean);
}
