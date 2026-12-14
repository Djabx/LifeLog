/**
 * Errors of the data layer, said in the language of the screen. The worker has no language: it
 * throws `coded('err.…')`, whose message is the i18n key (and its values as JSON after a `|`), and
 * the page turns it into a sentence (`errorText`, in `db/client.ts`).
 */
import type { CoreKey } from './i18n/fr';

export type ErrKey = Extract<CoreKey, `err.${string}`>;

/** An error whose message is an i18n key, with the values its sentence needs. */
export function coded(key: ErrKey, params?: Record<string, string | number>): Error {
  return new Error(params ? `${key}|${JSON.stringify(params)}` : key);
}

/** The sentence for a coded message; any other message as it is. */
export function errorText(
  message: string,
  t: (key: ErrKey, params?: Record<string, string | number>) => string,
): string {
  const m = /^(err\.[\w.]+)(?:\|(\{.*\}))?$/.exec(message);
  if (!m) return message;
  let params: Record<string, string | number> | undefined;
  try {
    params = m[2] ? JSON.parse(m[2]) : undefined;
  } catch {
    return message;
  }
  const text = t(m[1] as ErrKey, params);
  return text === m[1] ? message : text;
}
