# 0013. Connector requests only reach public addresses

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-1 (`audit/security.md`), thread "Corriger les constats de l'audit sécurité"

## Context

Calendars, CalDAV, forges and Lichess are fetched by the server from an address a user types. `net::check_url` refused plain http and local-looking hosts, but only on the first URL and only on the host text. The client followed up to five redirects without looking at them, and a public name that resolves to `127.0.0.1` or `169.254.169.254` passed. A user could therefore make the server read its own network (cloud metadata, the NUC's LAN services).

## Decision

- `net::client()` checks every redirect hop with the same rules as the first URL (https only, no local host or literal private IP), and gives up after five hops.
- `net::client()` resolves names itself (`PublicResolver`) and drops every non-public address, failing when none is left. The connection is made to the address that was checked, which also closes DNS rebinding (no second lookup between check and connect).
- `net::public` also covers IPv4-mapped and NAT64 IPv6, multicast, `0.0.0.0/8`, `192.0.0.0/24`, benchmarking, reserved and documentation ranges.
- The webhook client uses the same resolver when `webhooks.local_targets = false`, so its check at send time and the connection can no longer disagree. With `local_targets = true` (the default) nothing changes.

## Options considered

- Re-resolving in `check_url` only: simple, but leaves the rebinding window between the check and the connect. Rejected.
- A proxy or network namespace for the service: stronger, but a deployment concern that cannot be done from the code; `IPAddressDeny` for the unit is tracked as SEC-8.

## How

`server/src/net.rs` (policy, resolver, tests), `server/src/outhooks/send.rs` (client built from the setting), `server/src/lib.rs`. Tests: unit tests for the ranges and the redirect policy, an integration test with a local server answering a redirect to a loopback address. No data model change.

## Consequences

A calendar server that really lives on a private address can no longer be used by a connector (it was refused already when typed as such). Tests that need a local fake server pass their own client.

## Progress

- [x] redirect policy, resolver, ranges, webhook client, tests
