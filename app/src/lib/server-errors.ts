/**
 * Errors from the server's connectors. The server says why with a stable `code` (and the values the
 * text needs): the app writes the sentence in the language of the screen, and keeps the server's
 * own text for a code it does not know (an older app, a newer server).
 */
import { t } from './i18n/index.svelte';
import type { Key } from './i18n/fr';

type Args = Record<string, unknown>;

/** The reason of a network failure in words; an unknown reason is shown as it is. */
function whyText(why: string): string {
  const key = `serr.why.${why}` as Key;
  const s = t(key);
  return s === key ? why : s;
}

/** The sentence for a code, or `fallback` when this app has none for it. */
export function describeError(code: string | undefined, args: Args | undefined, fallback: string): string {
  if (!code) return fallback;
  // « calendar.network » says at which step it failed.
  const base = code === 'calendar.network' && typeof args?.step === 'string' ? `${code}.${args.step}` : code;
  const key = `serr.${base}` as Key;
  const params: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (typeof v === 'number') params[k] = v;
    else if (typeof v === 'string') params[k] = k === 'why' ? whyText(v) : v;
  }
  const s = t(key, params);
  return s === key ? fallback : s;
}

/**
 * A source's `last_error`: the server keeps `{"code","args","text"}` for a failure it can name, or
 * a plain text. Returns what to show (nothing when there is no error).
 */
export function lastError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const e = JSON.parse(raw) as { code?: string; args?: Args; text?: string };
      if (typeof e.code === 'string') return describeError(e.code, e.args, e.text ?? raw);
    } catch {
      /* not ours: shown as it is */
    }
  }
  return raw;
}
