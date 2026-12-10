/**
 * Where an entry comes from: typed by hand, read from a forge account (GitHub, GitLab…), or
 * brought by a calendar. Each origin has a stable key, so the calendar view can filter on it.
 */
import { FORGE_ICONS, host, type ForgeKind } from './forges';
import { readHealthSource } from './health/plan';
import { t } from './i18n/index.svelte';
import { readSource } from './io/ics';
import { readLichessSource } from './io/lichess';
import { readTraceSource } from './io/trace-import';
import type { LifeEvent } from './types';

export interface Origin {
  /** Same key for every entry of the same origin. */
  key: string;
  icon: string;
  /** « GitHub · alex », « Perso » or « Saisie à la main »: kind is translated by the caller. */
  label: string;
}

export const HAND: Origin = { key: 'hand', icon: '✍️', label: '' };
const TRACE = (): Origin => ({ key: 'trace', icon: '🗺️', label: t('trace.origin') });
const STRAVA = (): Origin => ({ key: 'strava', icon: '🚴', label: t('strava.origin') });
const LICHESS = (): Origin => ({ key: 'lichess', icon: '♟️', label: t('lichess.origin') });
const HEALTH = (): Origin => ({ key: 'health', icon: '❤️', label: t('health.origin') });

const KINDS = new Set<string>(['github', 'gitlab', 'forgejo']);

/**
 * `kindLabel` turns `github` into « GitHub ». `look` gives the name and icon the user chose
 * for a source (by its key), which win over the ones read from the entry.
 */
export function originsOf(e: Pick<LifeEvent, 'source'>, kindLabel: (k: ForgeKind) => string, look?: (key: string) => { icon: string; label: string } | undefined): Origin[] {
  const o = read(e, kindLabel);
  if (o.key === HAND.key) return [o];
  const style = (x: Origin): Origin => {
    const chosen = look?.(x.key);
    return chosen ? { key: x.key, icon: chosen.icon || x.icon, label: chosen.label || x.label } : x;
  };
  return [o, ...alsoOf(e, o.key)].map(style);
}

/** The origins of an entry as one: the first one's key, the names joined when a second source saw it too. */
export function originOf(e: Pick<LifeEvent, 'source'>, kindLabel: (k: ForgeKind) => string, look?: (key: string) => { icon: string; label: string } | undefined): Origin {
  const all = originsOf(e, kindLabel, look);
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
    const x = k === 'strava' ? STRAVA() : k === 'trace' ? TRACE() : k === 'health' ? HEALTH() : null;
    if (x && !seen.has(x.key)) {
      seen.add(x.key);
      out.push(x);
    }
  }
  return out;
}

function read(e: Pick<LifeEvent, 'source'>, kindLabel: (k: ForgeKind) => string): Origin {
  if (!e.source) return HAND;
  let s: Record<string, unknown>;
  try {
    s = JSON.parse(e.source);
  } catch {
    return HAND;
  }
  if (!s || typeof s !== 'object') return HAND;
  if (typeof s.sha === 'string' && typeof s.forge === 'string') {
    const kind = typeof s.kind === 'string' && KINDS.has(s.kind) ? (s.kind as ForgeKind) : null;
    const h = typeof s.host === 'string' ? s.host : '';
    const where = kind ? (h === host(kind === 'github' ? 'github.com' : kind === 'gitlab' ? 'gitlab.com' : '') ? kindLabel(kind) : h || kindLabel(kind)) : '';
    const login = typeof s.login === 'string' ? s.login : '';
    return {
      key: `forge:${s.forge}`,
      icon: kind ? FORGE_ICONS[kind] : '🧑‍💻',
      label: [where, login].filter(Boolean).join(' · '),
    };
  }
  if (readHealthSource(e.source)) return HEALTH();
  if (readTraceSource(e.source)) return s.from === 'strava' ? STRAVA() : TRACE();
  if (readLichessSource(e.source)) return LICHESS();
  const cal = readSource(e.source);
  if (cal) return { key: `cal:${cal.feed ?? cal.cal}`, icon: '📆', label: cal.cal };
  return HAND;
}

/** The labels of where a tracker's entries come from (« Apple Santé », « GitHub · alex »…), hand-typed ones left out. */
export function originLabels(events: readonly Pick<LifeEvent, 'source'>[], kindLabel: (k: ForgeKind) => string, look?: (key: string) => { icon: string; label: string } | undefined): string[] {
  const seen = new Map<string, string>();
  for (const e of events) {
    if (!e.source) continue;
    const o = originOf(e, kindLabel, look);
    if (o.key !== HAND.key && !seen.has(o.key)) seen.set(o.key, o.label);
  }
  return [...seen.values()].filter(Boolean);
}
