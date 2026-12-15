# UX audit

Living file maintained by the `ux-auditor` agent and by developers (see [`docs/AUDITS.md`](../docs/AUDITS.md)).

Statuses: `open`, `planned` (accepted, link the PR or issue), `fixed` (link the PR), `rejected` (give the reason, so the audit does not raise it again).

| ID | Priority | Status | Finding | Where | Notes |
| --- | --- | --- | --- | --- | --- |
| UX-1 | P2 | fixed | The one-tap log button of the compact row is only 32 px high (44 px wide), under the 44 px touch target for the app's most frequent action; a mis-tap lands on the neighbouring row. | `app/src/ui/components/CompactRow.svelte:112` | Raise `min-height` to 44 px (or pad the hit area with a pseudo-element). Size S. Fixed: `.log` is 44 px high (PR pending). |
| UX-2 | P2 | fixed | The scope select of the new API token form has a hard-coded French `aria-label="Portée"`, so English users get a French accessible name; the test also relies on it. | `app/src/ui/components/SyncPanel.svelte:281` | Add a `sync.token.scope` key in `en.ts`/`fr.ts`, use `t()`, update `ui/test/server.test.ts:240`. Size S. Fixed: key `sync.token.scope` (PR pending). |
| UX-3 | P3 | fixed | Month and year navigation buttons of the date picker are 36 px, and the tag selection box is 22 px (row itself is padded, so OK), below the 44 px target on phones. | `app/src/ui/components/DateTimeInput.svelte:313` | Enlarge the `.nav` buttons to 44 px. Size S. Fixed: `.nav` is 44 px (PR pending); the tag box row is padded, left as is. |
| UX-4 | P3 | fixed | Every destructive action (delete tile, purge trash, unlink account, revoke token) uses the native `confirm()`: unstyled, not localized buttons (OS language), and chained dialogs for unlink then trash. Prefer an in-app dialog with an undo toast for reversible actions. | `app/src/ui/screens/TileForm.svelte:297`, `app/src/ui/components/ConnectorAccounts.svelte:168` | Shared confirm component with named action buttons; undo toast where data goes to trash. Size M. Fixed: [ADR 0012](../docs/adr/0012-in-app-confirmation-dialog.md) (PR pending); undo toast left as is (trash deletions already have one). |

_Last audit: 2026-12-15._
