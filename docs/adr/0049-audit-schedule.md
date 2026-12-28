# 0049. The audit schedule is adopted: weekly architecture, monthly for the others

- Status: superseded by 0096
- Date: 2026-12-19
- Related: audit finding `PROC-3`

## Context

`docs/AUDITS.md` called its schedule "proposed": weekly for every audit. In practice the UX and security audits ran once (2026-12-15) and found little to add, the architecture audit runs weekly, and the process audit had never run. Nothing said which rhythm was the rule.

## Decision

Architecture weekly (Friday), process monthly (first Monday), UX and security monthly and after a release that touches their area. The word "proposed" goes. Where no scheduled routine exists yet, the maintainer asks for the run.

## Options considered

- Keep everything weekly: more cost than value for the audits that found little.
- Never schedule, only on request: findings would arrive late, as the first run of this audit showed.

## How

Rewrite the Schedule section of `docs/AUDITS.md`.

## Consequences

Fewer runs for the UX and security audits; their findings may wait up to a month. The schedule itself lives in the project's routines, not in the repository: this page says what they should be.

## Progress

- [x] `docs/AUDITS.md` updated
