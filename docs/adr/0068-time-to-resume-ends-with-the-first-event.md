# 0068. "Time to resume" ends with the first event of the period

- Status: implemented
- Date: 2026-12-24

## Context

A tile with an "at least" goal turns red and says "Time to resume" when the last finished period missed the goal. The alert only went away once the goal of the running period was met. With a goal of 2 runs a month missed in November, a run on 22 December left the tile red two days later, next to a goal shown as in progress (1 / 2): it asked to resume what had just been resumed.

## Decision

The alert goes away as soon as something was done in the running period. The goal bar says how much is left.

## Options considered

- Keep the alert until the goal is met: right for a goal of 1, where both rules are the same, wrong for the others.
- Compare the time since the last event with the usual pace: more to explain, for little.

## How

`lapsed` in `goalStatus` (`app/src/lib/domain/stats.ts`). A limit ("at most") does not use the alert, and streaks do not change.

## Consequences

A goal missed several periods in a row shows no alert during a period where something was done. The alert comes back at the start of the next period if the goal was missed again, until the first event.

## Progress

- [x] Rule and test ([#412](https://github.com/Djabx/lifelog/pull/412))
