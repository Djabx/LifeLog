# 0039. Every live connector fills the diagnostic panel: forges, calendars, Lichess

- Status: implemented
- Date: 2026-12-17
- Related: Alex: "the diagnostic panel was added, could we use it?", then "shouldn't we have it on all our connectors?"; ADR 0037 (the panel), 0035 (count by name), 0038

## Context

When a forge shows fewer commits than expected, nothing says why: which repositories were read, which authors' commits were seen and not counted, how far the GitHub search has read. The panel of ADR 0037 only kept the readings' history for the forges.

## Decision

A forge reading reports three lists with `accounts::report`, declared in the manifest's `diagnostics`: `left_out` (authors whose commits were seen in the repositories read and not counted: "name <address>" and the number of commits, most first), `repos` (each repository read, "yours / seen"), and, for GitHub, `history` (the date down to which the search has read, `✓` when done). The texts are numbers, dates and names, so nothing in them needs translating; the titles are in `connectors/forge/i18n`.

Calendars and Lichess do the same, in two lists each: `feeds` (a calendar read: past · upcoming · +added ~updated -removed; a Lichess link read: games or puzzles, seen · +added) and `in_error` (the calendar or link that failed, with the error text). Steam already had its own (ADR 0037). Every connector with an account (Steam, forges, calendars, Lichess) now has lists; Apple Health, Strava and GPS files are imports with no account, so they have no panel (their last import and count stay in Settings > Imported).

## Options considered

- A number in the account line ("n under your name"): it cannot say which identity to add.

## How

`read_link` in `connectors/forge/server/mod.rs` and the `read` of calendar and Lichess, `diagnostics` in each manifest, `*.diag.*` texts (fr, en). Tests: lists of a GitLab link with typed addresses, the history of a GitHub link, the calendar read and the Lichess links. Docs: SPEC.

## Consequences

The lists cover the repositories read in this reading (after the first, the recent window), up to 50 entries; the commits of colleagues appear in `left_out` on a shared instance, which is the point (the user picks their own identity from it, then types the address in the link).

## Progress

- [x] lists, manifest, texts, tests, docs
