# 0051. One report format for the auditors, and no `Write` tool

- Status: implemented
- Date: 2026-12-19
- Related: audit finding `PROC-6`

## Context

The four auditors had `Edit` and `Write` although each may change one existing file only, and the "Report format" paragraph was copied four times, so a rule change meant four edits. `architect` runs on `opus` and the others on `sonnet`, without a stated reason.

## Decision

The shared format moves to `docs/AUDITS.md`; each agent keeps its file, ID prefix and what counts as evidence. `Write` is removed from the auditors' tools (`Edit` is enough to update a table). `architect` keeps `opus`, and the reason and the way to test `sonnet` are written in `docs/AUDITS.md`.

## Options considered

- Switch `architect` to `sonnet` now: no evidence yet that it finds as much; the cost is one run a week.

## How

The four files of `.claude/agents/` and `docs/AUDITS.md`.

## Consequences

One place to change the format. An auditor can no longer create files.

## Progress

- [x] Format moved, `Write` removed
