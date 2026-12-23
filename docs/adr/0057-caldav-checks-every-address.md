# 0057. CalDAV checks every address it requests

- Status: implemented
- Date: 2026-12-23
- Related: audit finding SEC-10 (`audit/security.md`), completes [ADR 0013](0013-connector-requests-reach-only-public-addresses.md) (SEC-1)

## Context

ADR 0013 keeps connector requests on public https addresses: `net::check_url` for the address a user types and for each redirect, `PublicResolver` for names. CalDAV discovery also follows addresses found in the *body* of an answer. `calendar-home-set` was checked, `current-user-principal` was not. An IP literal needs no name lookup, so the resolver does not see it either: a user's own CalDAV server could make LifeLog send a `PROPFIND` to loopback, the cloud metadata address or the LAN, and an `http://` address would have received the account password in clear.

## Decision

`dav`, the one function that sends CalDAV requests, runs `check_url` on its address. The checks its callers made on derived addresses are no longer needed for safety.

## Options considered

- Check `current-user-principal` where it is read, as for `calendar-home-set`: the smallest change, but the next derived address can be forgotten again. Dropped.
- Check in the HTTP client for every connector: reqwest has no hook on the first request, so it needs a wrapper around the client used by all connectors. The other connectors only build addresses from a base that is already checked. Dropped for now.

## How

`connectors/calendar/server/fetch.rs`. Test: a CalDAV server whose principal is a loopback address, then a plain http one; both are refused with the code of `check_url`. No data model change.

## Consequences

A CalDAV server on a private address still works when the administrator lists it in `allow_private_hosts` (ADR 0023), since `check_url` applies that list. A server that announces its principal over plain http is refused.

## Progress

- [x] check in `dav`, test
