# 0043. Reported diagnostic lists are checked against the manifests

- Status: implemented
- Date: 2026-12-18
- Related: audit finding `ARCH-16`, ADR 0037

## Context

A reader reports a list for the diagnostic panel with `accounts::report("key", items)`, and the panel shows only the keys its manifest declares in `diagnostics`. Nothing linked the two: a typo or a renamed key would make a list vanish without any error.

## Decision

A server test (`every_reported_list_is_in_the_manifest`) reads the code of each connector, collects the literal keys given to `accounts::report`, and requires them to be exactly the keys of its manifest's `diagnostics` (a key must be a literal, so the scan stays reliable). The sentence in `docs/CONNECTORS.md` no longer names one connector.

## Options considered

- A debug assertion inside `report`: the reader does not say which connector it is (the report goes through a task-local), so it cannot check.
- A source scan in a test (chosen): same style as the connector guards, no runtime cost.

## Consequences

A new connector with a diagnostic list fails the test until its manifest declares the list, and the other way round.

## Progress

- [x] test, CONNECTORS.md
