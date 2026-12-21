# 0053. The buttons of a source row reach the 44 px touch target

- Status: implemented
- Date: 2026-12-21
- Related: audit finding `UX-5` (`audit/ux.md`)

## Context

Each connector account line in Settings has icon-only buttons (🩺 diagnostics, 🎨 look, ⚙️ settings). They use `.btn.small`, 36 px high and 6 px apart. They are the only way into the account's panels, on a phone, and a mis-tap opens the wrong panel.

## Decision

Give the `.tool` buttons of `SourceRow.svelte` a 44 px minimum width and height, the touch target the rest of the app already follows (UX-1, UX-3).

## Options considered

- Pad the hit area with a pseudo-element: keeps the look but hides the real size, and neighbouring areas would overlap at a 6 px gap.
- Larger gap only: does not fix the target size.

## How

`app/src/ui/components/SourceRow.svelte`: `.tool { min-width: 44px; min-height: 44px; padding: 0 }`. The row already wraps the account name, so there is room. A layout size cannot be measured in jsdom, so no new test; the existing tests keep covering the buttons.

## Consequences

The three buttons take 6 px more each in height; nothing else moves.

## Progress

- [x] CSS change
- [x] Audit row set to `fixed`
