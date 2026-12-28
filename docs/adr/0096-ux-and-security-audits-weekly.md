# 0096. The UX and security audits run weekly

- Status: implemented
- Date: 2026-12-28
- Related: audit finding `PROC-10` (`audit/process.md`), PR #453; supersedes ADR 0049

## Context

ADR 0049 made the UX and security audits monthly because their second look had found little. Their routines stayed weekly, and nine releases in nine days gave them something to read: the UX runs of 2026-12-21, 26 and 28 brought 3, 6 and 6 real findings, the security runs of 12-23 and 26 brought 2 and 1, all fixed. The written schedule was wrong, not the runs. Two other habits were not written: fixes stacked on the audit PR, and what `Last audit` must say so that the next run knows where to start.

## Decision

- UX on Monday, security on Wednesday, architecture on Friday, process on the first Monday of the month.
- Once Alex agrees to the fixes, they may go on the audit PR or be stacked on it, so that everything merges at once.
- `Last audit` gives the date, the commit audited, what was covered and what was not.

## Options considered

- Set the two routines to monthly, as ADR 0049 decided: findings would wait up to a month while features land every day.
- After each release only: that is almost every day at the moment.

## How

`docs/AUDITS.md`. The routines already run at this rhythm and do not change.

## Consequences

Two more agent runs a week than ADR 0049 planned, on `sonnet`. When features slow down and runs find nothing, go back to monthly.

## Progress

- [x] `docs/AUDITS.md` updated
