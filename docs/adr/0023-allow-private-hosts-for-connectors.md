# 0023. The administrator can allow private hosts for connectors

- Status: implemented
- Date: 2026-12-16
- Related: ADR 0013 (public addresses only), audit finding SEC-1 (`audit/security.md`), thread "Corriger la connexion à une forge auto-hébergée"

## Context

ADR 0013 makes the connectors (forges, calendars, CalDAV, Lichess) connect only to public addresses. A self-hoster whose forge or calendar server sits on the LAN, or whose public name resolves to a private address at home (split-horizon DNS, e.g. `git.example.org` → `192.168.x.y`), could no longer add the account: the resolver dropped every address and the app only said "forge unreachable (cannot connect)", which does not tell what to do.

## Decision

- A new option `allow_private_hosts` (`LIFELOG_ALLOW_PRIVATE_HOSTS`, comma separated; NixOS `services.lifelog.allowPrivateHosts`) lists what the connectors may reach on a private network: a host name (`git.example.org`), a sub-domain wildcard (`*.home.lan`), an address (`192.168.1.10`) or a network (`192.168.1.0/24`). It is empty by default, so the protection is unchanged.
- A listed host name may resolve to any private address (the name is what the administrator trusts); a listed address or network is allowed whatever the name that leads to it. Public addresses are always allowed.
- Nothing else changes: every redirect hop goes through the same check, so an allowed host cannot send the server to another private host that is not listed. The connection is still made to the address that was checked (no rebinding window).
- Refusals are now explicit: the error says "private address refused" and names the host and the option (code `url.local_refused`, or `why = private` on a connector network error), instead of a generic "cannot connect".

## Options considered

- A boolean "allow everything private": simpler but turns the whole protection off for one forge. Rejected.
- Per-user opt-in in the app: any user could then probe the server's LAN, which is what SEC-1 closes. The choice belongs to the administrator.

## How

`server/src/net.rs` (`Policy`, `set_policy`, `refused`), `server/src/config.rs`, `server/src/lib.rs`, the forge and calendar network errors, `nix/module.nix`, app strings `serr.why.private` and `serr.url.local_refused`. Tests: unit tests of the entries, the matching and the refusal detection. No data model change.

## Consequences

The administrator must name private hosts explicitly. With `webhooks.localTargets = false` on NixOS the unit also denies private ranges at the kernel level: add the addresses to `ipAddressAllow` too.

## Progress

- [x] option, policy in the resolver and URL check, explicit errors, NixOS option, docs, tests
