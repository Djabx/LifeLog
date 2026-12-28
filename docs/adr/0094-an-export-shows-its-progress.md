# 0094. An export shows its progress

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `UX-19` (`audit/ux.md`), [ADR 0084](0084-a-backup-says-which-files-it-lacks.md)

## Context

Exporting from Settings only greyed the buttons. The full archive reads every attached file, one by one and from the server for those the device does not hold: on a phone, the tap seemed to do nothing for a while.

## Decision

A line under the buttons says that the export is being prepared and, for the full archive, how many attached files are in so far, out of how many. It goes away when the file is downloaded or the export is given up.

## Options considered

- A progress bar: the time per file varies too much (on the device or on the server) for a bar to say more than the count.
- The same count in Organize: its bar already says it is working, and a partial export has few files.

## How

`app/`: `exportBackup` reports each file it adds, `exportAs` passes it on, `Settings.svelte` shows it (`role="status"`). Tests in `export.test.ts` and `settings-export.test.ts`.

## Consequences

The same content attached twice counts once, as it is stored once in the archive. After a "Try again", the count goes on from the files already in.

## Progress

- [x] code and tests (https://github.com/Djabx/lifelog/pull/450)
- [x] audit row set to `fixed`
