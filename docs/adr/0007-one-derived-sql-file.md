# 0007. One file for the readable export layer

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-7` (`audit/architecture.md`)

## Context

SPEC says the readable layer of an export is built by a single SQL file, `exports/derived.sql`, that the app and the server both run. In fact there were three byte-identical copies (`exports/derived.sql`, `server/src/export_derived.sql`, `app/src/lib/db/export-derived.sql`) and nothing kept them equal: changing one would make app and server exports differ.

## Decision

Both sides read `exports/derived.sql` itself: the server with `include_str!("../../exports/derived.sql")`, the app with a Vite `?raw` import (`fs.allow` already reaches the repository root). The two copies are deleted. Both Nix builds already ship `exports/`.

## Options considered

- **One file** (chosen): nothing to keep in sync.
- **A `cmp` step in CI**: keeps three files to edit for every change.

## How

`server/src/export.rs`, `app/src/lib/db/store.ts`, comments in `nix/app.nix` and `nix/server.nix`; `.github/workflows/nix.yml` also runs when `exports/` (or `docs/sync-columns.json`, read by the app build since ADR 0003) changes.

## Consequences

The app and the server cannot drift apart on the readable layer. A build that copies only `app/` or only `server/` must also take `exports/` (the Nix builds do).
