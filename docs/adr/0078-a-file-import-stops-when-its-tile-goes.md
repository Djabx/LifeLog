# 0078. A file import stops when its tile goes

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-26`, [ADR 0069](0069-a-reading-follows-changes-of-its-link.md)

## Context

Apple Health and Strava exports are imported by the server, in the background, in batches. The chosen tiles were checked once, at the start. A tile merged or deleted during the import took the rest of the events in the trash, and the screen said that the import was done.

## Decision

Before each batch, the import checks that the tiles this batch fills are still there. When one is gone, it stops with the coded error `import.tile_gone`, which the app shows in the language of the screen: import the file again into the tile to use. What was already written stays, and is not added twice.

## Options considered

- Follow the merge and go on in the kept tile: the server does not know which measure of the kept tile takes which value.
- Refuse a merge or a deletion during an import: these are made on the device, possibly offline.
- Skip only the types of the missing tile and go on: the import would end as done with a part missing, or need a new kind of result, for a rare case.

## How

`imports::tiles_there` in `server/src/imports.rs`, called by both connectors. A failed import keeps its error as `error::describe` writes it, like the `last_error` of an account; the two screens read it with `lastError`. They also sync after a failure, so that a second import finds the tiles that the first one made.

## Consequences

A tile that goes while a batch is being written still takes that batch in the trash; the next check stops the import, unless it was the last batch.

## Progress

- [x] Check before each batch, translated error, tests ([#425](https://github.com/Djabx/lifelog/pull/425))
