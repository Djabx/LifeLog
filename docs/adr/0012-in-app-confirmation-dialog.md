# 0012. An in-app confirmation dialog instead of the browser's `confirm()`

- Status: implemented
- Date: 2026-12-15
- Related: audit finding UX-4 (`audit/ux.md`), thread "Corriger les constats de l'audit UX"

## Context

Every destructive action (delete a tile, empty the trash, unlink or remove an account, revoke a token or a webhook) asked with the native `confirm()`. Its look is the browser's, its buttons are « OK / Cancel » in the OS language rather than the app's, the buttons do not name the action, and removing an account chained two dialogs (remove, then « also trash the events? » where Cancel meant « keep »).

## Decision

- A promise-based helper in `lib/confirm.svelte.ts`: `confirmAction(message, label)` (yes/no, the yes button named after the action) and `choose(message, choices)` (one button per outcome, `null` when cancelled).
- One `ConfirmDialog` mounted in `App.svelte`: a modal `<dialog>`, always with a Cancel button, 44 px buttons, destructive ones in the warning colour.
- The two chained questions (unlink or remove an account, then trash its events) become one question with two buttons: « keep the events » and « trash the events ».
- Without a mounted dialog (screen tests), the helper falls back on the browser's `confirm()`, so the existing tests keep stubbing it; `ConfirmDialog.test.ts` covers the real dialog.

## Options considered

- Undo toast instead of a question for what goes to the trash: not done here. Tile and selection deletion already offer « Undo » after the fact; purging for good must keep asking. Revisit if Alex wants fewer questions.
- A third-party dialog library: rejected, a 60-line component is enough.

## How

`app/src/lib/confirm.svelte.ts`, `app/src/ui/components/ConfirmDialog.svelte`, the 20 call sites, strings in `en.ts`/`fr.ts`. No data, server or MODEL change.

## Consequences

Same flows, with labelled buttons in the app's language. Callers are `async` (they `await` the answer). A new question cancels one still unanswered.

## Progress

- [x] helper, dialog, call sites, tests
