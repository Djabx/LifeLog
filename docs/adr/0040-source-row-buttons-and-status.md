# 0040. Source rows: aligned buttons, status behind the diagnostic panel, pressed buttons

- Status: implemented
- Date: 2026-12-18
- Related: Alex: "buttons are misaligned, the 'read on…' status clutters, buttons should look pressed while their panel is open"; ADR 0037 (the diagnostic panel), 0039

## Context

On a phone the 🩺 🎨 ⚙️ buttons of a source row wrapped differently per row (two beside the text, one alone below), because the name, the instance link and a three-line status shared the same wrapping line. The status ("Read on … · 5 repositories read · 1006 commits to you · 8001 on the tile") hid what matters. A button opening a panel had no style beyond `aria-expanded`, so it looked like the others.

## Decision

- The name column takes the room that is left and wraps by itself; the three buttons sit in a group that never leaves the line (right side, same place on every row).
- A live account's line no longer says when it was read nor its figures: they move to the 🩺 panel (the figures line above its tabs, the last reading in Details). The line only says what failed, in red (⚠️ and the error: on the feeds' chips when the account feeds tiles, under the name when it feeds none, where it also says it feeds no tile), plus the usual "feeds" chips. Imports (no panel) keep their "Last import" text.
- A button whose panel is open is drawn pressed (accent fill, inner shadow) for as long as the panel is open, whatever is tapped meanwhile.

## Options considered

- A: buttons only, no status at all (nothing says that a reading works without opening the panel).
- C: a labelled tab bar under the name (clear, but a line more for each account).
- B (kept, without its green status line, on Alex's remark: only show when red).

## How

`SourceRow.svelte` (layout, `problem`, `.tool[aria-expanded='true']`), `ConnectorAccounts.svelte` (no `sub`, passes `figures`), `ConnectorDiagnostics.svelte` (`figures`). Test in `connector-links.test.ts`. Docs: SPEC.

## Progress

- [x] layout, pressed style, status moved, test, docs
