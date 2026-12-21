# 0054. The diagnostic switch is two pressed-state buttons

- Status: implemented
- Date: 2026-12-21
- Related: audit finding `UX-6` (`audit/ux.md`)

## Context

The Details / History switch of the diagnostic panel was declared `role="tablist"` with `role="tab"` chips, but nothing is a `tabpanel`: no `aria-controls`, no arrow keys, so screen readers announced tabs that control nothing. The chips (about 28 px) and the feed chips of a source row (about 24 px) were under the 44 px touch target.

## Decision

Use two plain buttons with `aria-pressed`, and give both kinds of chip a 44 px minimum height.

## Options considered

- Complete the tabs pattern (panel role, `aria-controls`, roving tabindex): more code and keyboard handling for a two-way switch inside a panel.

## How

`ConnectorDiagnostics.svelte` (drop the roles, add `aria-pressed`, `min-height`), `SourceRow.svelte` (`.chip` height). The diagnostics test now reads the pressed state of both buttons.

## Consequences

Simpler markup, same look; chips are taller.

## Progress

- [x] Markup and CSS
- [x] Test
- [x] Audit row set to `fixed`
