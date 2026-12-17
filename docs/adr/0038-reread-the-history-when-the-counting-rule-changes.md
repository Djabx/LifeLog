# 0038. A link reads its whole history again when the counting rule changes

- Status: implemented
- Date: 2026-12-17
- Related: after 0.44.0 a work GitLab showed only the last 2 days of commits while gitlab.com showed all; follows ADR 0035 (count by name) and ADR 0027

## Context

A reading looks back two days before the previous one. When the rule that decides which commits count changes (ADR 0027, ADR 0035), a link already read keeps the commits it skipped under the old rule: only the last two days are looked at again, so only those gain the commits the new rule counts. Links read for the first time after the change (or whose addresses already matched, like gitlab.com) show everything.

## Decision

The link keeps `rule`, the number of the counting rule of its last reading (`RULE`, 2 now: addresses and login, plus the author's name). A link whose `rule` is not the current one reads its whole history again (from its start date), without calling the webhooks (they are for new commits), and notes the new rule. GitHub's search goes by login, which the rule does not touch: it keeps its own window.

## Options considered

- Telling the user to press "purge and reimport": the user should not have to know; that button also erases and rebuilds.
- Reading the whole history at every reading: heavy for nothing.

## How

`RULE`, `Ask.rule`, `search_from` in `connectors/forge/server/mod.rs`; doc: SPEC. Tests: a link without `rule` reads from the start (the `since` of its repository list), then only what is new.

## Consequences

Every future change of the rule bumps the number and pays one full reading per link. Existing events are kept; only new ones are added.

## Progress

- [x] state, re-read, tests, docs
