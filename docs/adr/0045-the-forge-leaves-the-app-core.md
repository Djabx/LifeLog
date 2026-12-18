# 0045. The forge leaves the app core

- Status: implemented
- Date: 2026-12-18
- Related: audit finding `ARCH-14`, ADR 0006 and 0036

## Context

ADR 0036 removed the connector ids from the app core, but its guard only matched an id as a whole quoted string. The forge still lived partly in the core: `lib/forges.ts` (kinds, icons, instances, token pages, commit parsing) was imported by six core files, which also built `t('forge.kind.…')` labels, rendered the commit block of the entry dialog and held the `forge.token` link hook. On the server, the core config had a Steam-only `steam_api`. A second commit-like connector would have copied all of it.

## Decision

- `forges.ts` moves to `connectors/forge/app/forges.ts`. The core asks the connector through `ConnectorApp`: `eventSource.provenance` (the commit line and its link), `linkHooks` and `transforms` (found lazily by `form-hooks.ts`), and `eventSource.read` receives a `text(key, args)` translator instead of a `kindLabel`.
- The empty state "No account yet." is a core string (`accounts.none`).
- The app guard also fails on an import of a module named after a connector and on a string key that starts with its id. What is left is listed with its reason and may only shrink: the trace reader and the calendar statistics are core; `server-errors.ts` (calendar codes), `DiscoveredTicks` and `GpxImport` still wait for their move.
- The server guard also fails on `"<id>.…"` strings and `<id>_…` names in the core. `steam_api` becomes `[connectors.steam] api`, read by the connector with `Config::connector_setting`; any connector can have such a table.

## Consequences

Breaking for a config file that sets `steam_api` (tests and mirrors only): the server refuses an unknown key and says so at start; the new table replaces it. A new commit-like connector brings its own module and strings.

## Progress

- [x] forge module, hooks, provenance, guards, config
- [ ] move the calendar error codes, `DiscoveredTicks` and `GpxImport` into their connectors (follow-up)
