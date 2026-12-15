# 0020. More hardening for the NixOS unit

- Status: implemented
- Date: 2026-12-15
- Related: audit finding SEC-8 (`audit/security.md`)

## Context

The unit already had a good set of sandboxing options. The audit listed what was missing (`ProtectProc`, `ProcSubset`, `PrivateUsers`, `RestrictSUIDSGID`, `ProtectKernelLogs`, `RemoveIPC`) and noted that with `webhooks.localTargets = true` (the default) the service can reach the LAN, and that the kernel could enforce what the server checks in code.

## Decision

- Always: `ProtectProc = "invisible"`, `ProcSubset = "pid"`, `ProtectKernelLogs`, `RestrictSUIDSGID`, `RemoveIPC`.
- `PrivateUsers` is on except with `database.createLocally`: the local PostgreSQL authenticates the service by its uid over a socket, and a user namespace changes what it sees. This could not be exercised here, so it is left out rather than risk a unit that cannot reach its database; with SQLite or a remote database it is on.
- With `webhooks.localTargets = false`, `IPAddressDeny` for the private, link-local, CGNAT and unique-local ranges, `IPAddressAllow = [ "localhost" ] ++ ipAddressAllow`. This is a second wall behind `net.rs` (ADR 0013) and the webhook check. The new option `services.lifelog.ipAddressAllow` lists the private addresses the service must still use (a proxy or database on another machine; the proxy when `listen` is not loopback), since the filter also applies to inbound packets.
- `localTargets = true` (the default) keeps the LAN open: that is Alex's Home Assistant case. The default is not changed.

## Options considered

- Deny the private ranges always: would break the default Home Assistant use and LAN reverse proxies.
- `PrivateUsers` always: see above.

## How

`nix/module.nix`; a flake check `module` evaluates the module with `localTargets` on and off and asserts the options (`nix build .#checks.<system>.module`); `docs/SPEC.md`.

## Consequences

Operators who set `localTargets = false` and keep a proxy on another machine must add it to `ipAddressAllow`. No change for the default setup besides the extra sandbox options.

## Progress

- [x] options, flake check, docs
- [ ] try `PrivateUsers` with a local PostgreSQL in a NixOS VM test, then drop the exception
