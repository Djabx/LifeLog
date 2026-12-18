# 0042. A reader cannot lose the epoch of a reimport

- Status: implemented
- Date: 2026-12-18
- Related: audit finding `ARCH-13`, ADR 0038

## Context

A connector link's `state` is a JSON blob shared by the core and the reader. A reimport writes `{epoch, reset}` into it, and `set_connector_link_state` replaced the whole blob. Lichess (`{since}`) and Steam (`{seen, done}`) wrote only their own keys, so the epoch went back to 0 and a second reimport started again at 1. Their ids do not include the epoch, so nothing broke yet, but a new connector would rediscover the contract by failing silently. Forge also invented its own `rule` number to read its history again after a counting change.

## Decision

The core owns `epoch`: `set_connector_link_state` keeps the stored one when the reader's object has none (a reader that sets it wins). The contract is written in `docs/CONNECTORS.md` ("Link state"), with the `reset` flag and the convention of a stored rule number.

## Options considered

- Core-owned key kept on write (chosen): small, no migration, readers unchanged.
- Columns on `connector_link` for `epoch`, `reset` and a version (migration, every reader changed): cleaner on paper, much larger; not needed yet.
- A generic `Reader::VERSION` that clears the cursor: forge's rule keeps part of its state (the search window), so one rule does not fit; left for the day a second connector needs it.

## How

`accounts::EPOCH`, the merge in `set_connector_link_state`, a test on every connector id and both backends, the CONNECTORS.md section.

## Consequences

Readers write only their own keys. The generic version check of ARCH-13 is not built: forge keeps its `rule`, documented as the convention.

## Progress

- [x] core change, test, documentation
