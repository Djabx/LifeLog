/** Webhooks of a tile: URLs, ready-made commands and the iOS Shortcuts template. */

import { isRating } from './domain/rating';
import type { Key } from './i18n/fr';
import type { TileField } from './types';

export type HookAction = 'start' | 'stop' | 'toggle';

export interface HookToken {
  id: string;
  name: string;
  scope: string;
  tile_id: string | null;
  last_used_at: string | null;
}

/**
 * Public iCloud link of the « LifeLog » shortcut template: one « Get contents of URL »
 * (POST) whose URL is asked when the shortcut is added. It holds no secret, so every
 * server can share it. Empty: the « Add to Shortcuts » button stays hidden.
 * Contents: Text (import question) → Get contents of URL (POST) → Show notification.
 */
export const SHORTCUT_TEMPLATE = 'https://www.icloud.com/shortcuts/d078a1031c194293ad4e4121d967a273';

/** The webhooks of one tile, from the account's token list. */
export function tileHooks(tokens: HookToken[], tileId: string): HookToken[] {
  return tokens.filter((x) => x.scope === 'webhook' && x.tile_id === tileId);
}

/** The webhook URL for an action (span tiles), or as is for a plain event. */
export function hookUrl(url: string, action: HookAction | null = null): string {
  if (!action) return url;
  const u = new URL(url);
  u.searchParams.set('action', action);
  return u.toString();
}

/** A sample JSON body naming every measure of the tile; the server matches names case-insensitively. */
function sampleBody(fields: Pick<TileField, 'name' | 'unit'>[]): string {
  const measures = Object.fromEntries(fields.map((f) => [f.name, isRating(f) ? 4 : 10]));
  return JSON.stringify({ measures, note: '…' });
}

/** A `curl` POST with a JSON body, quoted for a POSIX shell (a measure may be named « Verres d'eau »). */
function jsonPost(url: string, body: string): string {
  return `curl -X POST ${url} -H "Content-Type: application/json" -d '${body.replaceAll("'", `'\\''`)}'`;
}

/** `curl` lines shown once a webhook is created: label key and command. */
export function hookExamples(
  url: string,
  span: boolean,
  fields: Pick<TileField, 'name' | 'unit'>[] = [],
): [Key, string][] {
  if (span) {
    const lines = (['start', 'stop', 'toggle'] as const).map((a): [Key, string] => [
      `hook.ex.${a}`,
      `curl -X POST "${hookUrl(url, a)}"`,
    ]);
    // Measures are usually known when a period ends.
    if (fields.length) lines.push(['hook.ex.stopMeasures', jsonPost(`"${hookUrl(url, 'stop')}"`, sampleBody(fields))]);
    return lines;
  }
  return [
    ['hook.ex.now', `curl -X POST ${url}`],
    fields.length
      ? ['hook.ex.measures', jsonPost(url, sampleBody(fields))]
      : ['hook.ex.note', jsonPost(url, '{"note": "…"}')],
  ];
}

/** iPhone, iPod, and iPad (which says it is a Mac, but has a touch screen). */
export function isIOS(nav: { userAgent: string; platform?: string; maxTouchPoints?: number }): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1;
}

/** Whether to offer « Add to Shortcuts »: an iOS device and a published template. */
export function canAddShortcut(nav: Parameters<typeof isIOS>[0], template = SHORTCUT_TEMPLATE): boolean {
  return !!template && isIOS(nav);
}
