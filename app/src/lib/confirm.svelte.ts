import { t } from './i18n/index.svelte';

/** One button of a question: what it says and what asking resolves to when it is pressed. */
export interface Choice<T> {
  label: string;
  value: T;
  /** Destructive: drawn in the warning colour. */
  danger?: boolean;
  /** Only for the browser's own `confirm()` (no dialog mounted): the second question that stands for this choice. */
  fallback?: string;
}

export interface Question {
  message: string;
  choices: Choice<unknown>[];
  resolve: (value: unknown) => void;
}

/** The question on screen, rendered by `ConfirmDialog` (mounted once, in `App.svelte`). */
export const confirmState = $state<{ current: Question | null; hosted: boolean }>({ current: null, hosted: false });

/**
 * Asks a question with named buttons and resolves to the value of the pressed one, or `null` when it is cancelled.
 * Without a mounted `ConfirmDialog` (tests, embedded screens) it falls back on the browser's `confirm()`.
 */
export function choose<T>(message: string, choices: Choice<T>[]): Promise<T | null> {
  if (!confirmState.hosted) {
    if (!confirm(message)) return Promise.resolve(null);
    const later = choices.slice(1).find((c) => c.fallback && confirm(c.fallback));
    return Promise.resolve((later ?? choices[0]).value);
  }
  // A new question replaces an unanswered one: the old one counts as cancelled.
  confirmState.current?.resolve(null);
  return new Promise((resolve) => {
    confirmState.current = { message, choices, resolve: resolve as (v: unknown) => void };
  });
}

/** Yes or no, the yes button named after the action (« Delete », not « OK »). */
export async function confirmAction(message: string, label: string = t('common.confirm'), danger = true) {
  return (await choose(message, [{ label, value: true, danger }])) === true;
}

/** Closes the question on screen with an answer (`null` cancels). */
export function answer(value: unknown) {
  const q = confirmState.current;
  confirmState.current = null;
  q?.resolve(value);
}
