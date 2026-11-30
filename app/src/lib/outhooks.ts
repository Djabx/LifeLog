/** Outgoing webhooks of a tracker: LifeLog calls an address on each entry (server mode). */

import type { Key } from './i18n/fr';

/** How the body is shaped: a signed JSON (Standard Webhooks) or a chat/notification service. */
export type OutFormat = 'json' | 'discord' | 'slack' | 'ntfy';
export const OUT_FORMATS: OutFormat[] = ['json', 'discord', 'slack', 'ntfy'];

/** What happened to an entry. Spans also report their start and end. */
export type OutEvent = 'entry.created' | 'entry.updated' | 'entry.deleted' | 'span.started' | 'span.stopped';

export interface OutHook {
  id: string;
  tracker_id: string;
  name: string;
  url: string;
  format: OutFormat;
  events: OutEvent[];
  include_note: boolean;
  enabled: boolean;
  /** Last attempt, whatever its outcome. */
  last_attempt_at: string | null;
  /** HTTP status of the last attempt (null: no answer, e.g. a timeout). */
  last_status: number | null;
  /** First failure of the current run of failures, null when the last call worked. */
  failing_since: string | null;
  next_retry_at: string | null;
}

export interface Delivery {
  id: string;
  event: OutEvent | 'test';
  at: string;
  status: number | null;
  /** Milliseconds, or the error when there was no answer. */
  duration_ms: number | null;
  error: string | null;
  attempt: number;
}

/** The outgoing webhooks of one tracker. */
export function trackerOutHooks(all: OutHook[], trackerId: string): OutHook[] {
  return all.filter((h) => h.tracker_id === trackerId);
}

/** Events offered for a tracker: spans add their start and end. */
export function eventsFor(span: boolean): OutEvent[] {
  const base: OutEvent[] = ['entry.created', 'entry.updated', 'entry.deleted'];
  return span ? ['span.started', 'span.stopped', ...base] : base;
}

/** Events ticked on a new webhook. */
export function defaultEvents(span: boolean): OutEvent[] {
  return span ? ['span.started', 'span.stopped'] : ['entry.created'];
}

/** The format guessed from the address, so pasting a Discord link picks Discord. */
export function guessFormat(url: string): OutFormat | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname;
  if (/(^|\.)discord(app)?\.com$/.test(host) && u.pathname.startsWith('/api/webhooks/')) return 'discord';
  // Slack, and Mattermost's incoming webhooks (https://chat.example/hooks/…), take the same body.
  if (host === 'hooks.slack.com' || u.pathname.startsWith('/hooks/')) return 'slack';
  if (host === 'ntfy.sh' || /^ntfy\./.test(host)) return 'ntfy';
  return null;
}

/** Only http(s) addresses can be called. */
export function validUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/** The address as shown in a list: host and path, without the secret part of a Discord or Slack link. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    const path = parts.length > 2 ? `/${parts.slice(0, 2).join('/')}/…` : u.pathname.replace(/\/$/, '');
    return u.host + path;
  } catch {
    return url;
  }
}

export type HookHealth = 'new' | 'ok' | 'retrying' | 'off' | 'paused';

/** Where a webhook stands, for its status line. */
export function hookHealth(h: OutHook): HookHealth {
  if (!h.enabled) return h.failing_since ? 'off' : 'paused';
  if (!h.last_attempt_at) return 'new';
  return h.failing_since ? 'retrying' : 'ok';
}

/** Whether a status code counts as delivered. */
export function delivered(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

export const formatKey = (f: OutFormat): Key => `out.format.${f}`;
export const eventKey = (e: OutEvent | 'test'): Key => `out.event.${e}`;
