# 0036. The last connector names leave the app core

- Status: implemented
- Date: 2026-12-17
- Related: audit finding `ARCH-11` (`audit/architecture.md`); completes ADR 0006

## Context

ADR 0006 meant the core to name no connector, but it was checked by sampling and nothing enforced it. A guard test now fails on any connector id written as a string in the app core; it started with a list of ten exceptions that "may only shrink". Looked at one by one, nine were comments quoting an id, and one was real: `origin.ts` read forge commits itself (kind, host, login, icons) to name an origin. The tenth pair (`trace` in `db/attachments.ts` and `Attachments.svelte`) is the kind of an attached file, which is stored with the attachment and is not the connector.

## Decision

- The forge reads its own entries: `connectors/forge/app/index.ts` gives an `eventSource.read` that returns the origin key, label and icon of a commit. `origin.ts` asks any connector the same way and keeps no forge code.
- `eventSource.read` may return an `icon` and takes a `kindLabel` (the translation of an account kind); `banner` is optional, so the forge adds none to the entry dialog.
- The comments quoting ids are reworded.
- The guard test keeps one explanation for the only two files left (attachment kind `trace`).

## Options considered

- **Renaming the attachment kind**: it is stored data, and a migration for a word that is not a connector is not worth it.
- **Making the guard ignore comments**: an id in a comment is a sign the code is generic in name only; rewording costs little.

## How

`connectors/forge/app/`, `app/src/lib/{origin.ts,connectors/registry.ts}`, `EventDialog.svelte`, the guard in `connectors.test.ts`, `docs/CONNECTORS.md`. Tests: `connectors/forge/app/index.test.ts`, `origin.test.ts` (unchanged, still green).

## Consequences

A new connector with accounts of several kinds names its origins in its own `app/` module. The server side was already covered by `tests/connectors.rs`.

## Progress

- [x] Forge origin moved to its connector, exceptions removed
