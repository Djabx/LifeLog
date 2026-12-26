# 0075. A round reads several accounts at once

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-23`, [ADR 0056](0056-garmin-personal-api-connector.md)

## Context

A round of a connector read its accounts one after the other. A Garmin reading fetches up to 200 files with a pause before each, so the first readings of one user delayed every other Garmin user by minutes, round after round. In the same way, a slow forge or calendar server held back the accounts of all the others.

## Decision

Accounts are put in lanes. The accounts of a lane are read one after the other, and a round reads four lanes at once. The connector says the lane of an account:

- Garmin: one per account, each key has its own limits;
- forges and CalDAV: one per host, so an instance never gets two readings of a round at once;
- by default, one for the whole connector, as before. Lichess asks for one request at a time, and Steam refuses requests under load. The address of a published calendar link is a secret, so links share a lane too.

## Options considered

- Four accounts at once whatever the connector: against the rules of Lichess, and four readings at once for a small self-hosted forge.
- One task per account with its own clock: more moving parts for the same result, and nothing limits the total.

## How

`Live::lane` and `Reader::lane`, `for_each_concurrent` in `connector::round`. `futures-util`, already in the lock file through other crates, becomes a direct dependency. The guard of the engine still keeps one reading per account.

## Consequences

A round still ends with its slowest lane, and the next one starts after it: a long first reading makes the next round of the connector later, but no longer the current one for the others. A reading asked by a person starts at once, as before, outside the lanes.

## Progress

- [x] Lanes, tests, docs ([#421](https://github.com/Djabx/lifelog/pull/421))
