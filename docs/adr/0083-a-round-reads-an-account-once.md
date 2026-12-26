# 0083. A round reads an account once

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `SEC-12`, [ADR 0069](0069-a-reading-follows-changes-of-its-link.md), [ADR 0075](0075-a-round-reads-several-accounts-at-once.md)

## Context

A reading asked for while the account is being read follows it at once (ADR 0069), as many times as it is asked for. When the reading in progress was the one of a scheduled round, the round waited for all of them, and the next round starts only when this one ends. On a server with several users, a person who asked for a reading during each reading of their own account stopped the scheduled readings of that connector for everybody.

## Decision

A round reads an account once. When another reading was asked for meanwhile, it goes on in a background task, as if it had been asked for just after. `POST /connectors/{id}/accounts/{account}/sync` is also limited to 60 calls a minute per user, like the other routes that start work.

## Options considered

- A limit on the number of readings that follow each other: a change made during the last one would be missed until the next round, which ADR 0069 rules out.
- A time limit on a round: it would cut long first readings, which are legitimate.
- The rate limit alone: one request per reading is enough to hold a round, far under any limit.

## How

`Generic::sync` in `server/src/accounts.rs` reads once, releases the account and hands the rest to `spawn_read`, which loads the account again: its key may be what was just changed. Tests in `connectors/calendar/server/tests/calendar.rs`: a calendar whose every request asks for another reading does not hold the round, and the reading asked for still happens, with the secrets replaced meanwhile; the route answers `429` beyond the limit.

## Consequences

A round lasts as long as one reading of each account, and those are bounded (pages, sizes, timeouts). A person can still keep their own account busy: the rounds skip it meanwhile. The other routes that start a reading (a new account, link or setting) have no limit of their own, since they no longer hold anybody else.

## Progress

- [x] One reading per round, limit, tests, docs ([#433](https://github.com/Djabx/lifelog/pull/433))
