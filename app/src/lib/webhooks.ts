/** Webhooks of a tracker: URLs, ready-made commands and the iOS Shortcuts template. */

import type { Key } from './i18n/fr';

export type HookAction = 'start' | 'stop' | 'toggle';

export interface HookToken {
  id: string;
  name: string;
  scope: string;
  tracker_id: string | null;
  last_used_at: string | null;
}

/**
 * Public iCloud link of the « LifeLog » shortcut template: one « Get contents of URL »
 * (POST) whose URL is asked when the shortcut is added. It holds no secret, so every
 * server can share it. Empty: the « Add to Shortcuts » button stays hidden.
 * Contents: Text (import question) → Get contents of URL (POST) → Show notification.
 */
export const SHORTCUT_TEMPLATE = 'https://www.icloud.com/shortcuts/d078a1031c194293ad4e4121d967a273';

/** The webhooks of one tracker, from the account's token list. */
export function trackerHooks(tokens: HookToken[], trackerId: string): HookToken[] {
  return tokens.filter((x) => x.scope === 'webhook' && x.tracker_id === trackerId);
}

/** The webhook URL for an action (span trackers), or as is for a plain event. */
export function hookUrl(url: string, action: HookAction | null = null): string {
  if (!action) return url;
  const u = new URL(url);
  u.searchParams.set('action', action);
  return u.toString();
}

/** `curl` lines shown once a webhook is created: label key and command. */
export function hookExamples(url: string, span: boolean): [Key, string][] {
  if (span) {
    return (['start', 'stop', 'toggle'] as const).map((a): [Key, string] => [
      `hook.ex.${a}`,
      `curl -X POST "${hookUrl(url, a)}"`,
    ]);
  }
  return [
    ['hook.ex.now', `curl -X POST ${url}`],
    ['hook.ex.note', `curl -X POST ${url} -H "Content-Type: application/json" -d '{"note": "…"}'`],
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
