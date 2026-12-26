# 0084. A backup says which attached files it lacks

- Status: implemented
- Date: 2026-12-26
- Related: ADR 0079, PR #435

## Context

The `.zip` backup reads each attached file from the device, or else from the server. A file that cannot be had was left out without a word: the person kept a backup believing it was complete.

## Decision

When files are missing, the export asks before downloading. It says how many, and why: the server did not answer, or the content cannot be found any more. It offers to export without them, to try again (only when the server did not answer) or to cancel.

## Options considered

- A message after the download: simpler, but the incomplete file is already saved and nothing can be retried in place.
- Refusing to export: a file lost for good would block every backup.

## How

`exportBackup` (`app/src/lib/io/backup.ts`) takes a question to ask while files are missing; a retry reads only those. The export formats (`lib/io/export.ts`) ask it with the in-app dialog, so Settings and Organize behave alike. Tests in `export.test.ts`.

## Consequences

A backup with a file lost for good asks at every export. The other formats carry no files and do not change.

## Progress

- [x] App, tests, spec.
