# 0037. A diagnostic panel for connector accounts

- Status: implemented
- Date: 2026-12-17
- Related: Alex's request (Steam bug threads), ADR 0011, 0026, 0032, 0048; PR #346

## Context

An account row in Settings > External accounts says one line about its last reading. When Steam
sets games aside or fails on a few of them, there is no way to tell which ones or why, nor whether
the account failed once or has failed for a day. The core must not name a connector (ADR 0006), so
whatever is shown must come from the manifest.

## Decision

Every reading of an account is noted (when, how long, ok or not, entries added, the coded error) in
a new table `connector_reading`, the last 30 per account and none older than 30 days. A reader
may also report lists with `accounts::report(key, items)` (`{label, sub?, status?}`, 50 items kept
with the real total). The manifest declares them in `diagnostics` (`key`, `title`, `tone`); the app
shows them in a panel opened by a 🩺 button on the account row, with a Details tab (last reading,
tiles fed, declared lists) and a History tab (the kept readings), and a "Copy the report" button.
Steam is the first to report: `in_error` (games Steam failed on) and `set_aside` (games whose stats are private).

## Options considered

- A: counters only, inside the row's fold. No list of games, no history: does not answer "which games".
- B: panel with the last reading only: no table, but an intermittent failure leaves no trace.
- C (chosen by Alex): B plus the history of readings.

## How

Two stacked PRs on top of #346: server (migration 0030, `report`, `GET .../accounts/{id}/diagnostics`,
Steam reports, `docs/MODEL.md` and its SQL view, tests) then app (manifest `diagnostics`, the panel,
i18n, tests, captures). Nothing a reader reports may carry a secret: Steam reports game names and ids only.

## Consequences

Every account connector gets the history for free; a connector gets lists by calling `report` and
declaring them. Readings are deleted with the account (and kept out of exports and sync). A failed
reading does not know how many entries it added (0).

## Progress

- [x] Server (this PR)
- [x] App panel (stacked PR)
