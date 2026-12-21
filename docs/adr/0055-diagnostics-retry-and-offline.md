# 0055. A failed diagnostics request can be retried and says when offline

- Status: implemented
- Date: 2026-12-21
- Related: audit finding `UX-7` (`audit/ux.md`)

## Context

When the diagnostics request failed (offline, older server) the panel only said "unavailable": no retry, no distinction between the two causes, and the reread and copy buttons were hidden, so the user had to close and reopen the row.

## Decision

Show a Retry button that calls the loader again, and word the message "offline" when `navigator.onLine` is false.

## Options considered

- Retry automatically on reconnect: more state for a rarely opened panel; the button is enough.

## How

`ConnectorDiagnostics.svelte` (`load()` resets the failure, Retry button), keys `diag.offline` and `diag.retry` in `en.ts` and `fr.ts`. Tests: retry after a failure, and the offline message.

## Consequences

No change when the request succeeds.

## Progress

- [x] Retry and offline message
- [x] Tests
- [x] Audit row set to `fixed`
