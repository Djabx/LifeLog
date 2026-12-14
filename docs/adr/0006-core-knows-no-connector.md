# 0006. The core names no connector

- Status: implemented
- Date: 2026-12-14
- Related: audit finding `ARCH-6` (`audit/architecture.md`)

## Context

"Adding a connector is adding a directory" was only partly true, and the core depended on specific connectors:

- the secret box (forge, Lichess and CalDAV tokens) and the URL check against private addresses (outgoing webhooks, forges, Lichess) lived in `connectors/calendar/`, so removing or renaming that connector broke the core;
- the server state had one field per file import (`strava_jobs`, `health_jobs`) and `lib.rs` mounted their routes by hand;
- "a tile follows either forges or calendars" was written with both names in `accounts.rs` and `merge_links.rs`;
- the forge strings (52 keys) were in the core `fr.ts`/`en.ts`;
- the connector order (`PRIORITY`) was written twice (app and server), and `ConnectorId` and the `[[test]]` entries were lists to keep by hand.

## Decision

- **Shared helpers move to the core**: `server/src/secret.rs` (the secret box) and `server/src/net.rs` (HTTP client, `check_url`, `public`). Their error codes become `url.bad`, `url.bad_scheme`, `url.local_refused` (core strings).
- **File imports are found like readers**: a connector whose `server/mod.rs` has `pub fn import_routes()` gets them mounted under `/api/v1/import/<id>` by `build.rs`. Jobs live in one registry (`imports::Registry`, one `Jobs<J>` per job type), not in a field per connector.
- **Exclusion is a manifest field**: `"excludes": ["calendar"]` on the forge and `["forge"]` on the calendar. Linking refuses a tile that a listed connector already feeds (`<id>.tile_follows`, `<id>` being the connector already there), and merging tiles keeps the links of the kind the kept tile follows, for any connector that has the field.
- **Forge strings go to `connectors/forge/i18n`.**
- **Order is a manifest field**: `"priority"` (smaller first). Both sides sort by it; there is no `PRIORITY` list any more.
- **What cannot be discovered is checked**: Cargo cannot glob test targets and a TypeScript union cannot be read from files, so a server test fails when a `connectors/<id>/server/tests/<id>.rs` has no `[[test]]` entry, and an app test fails when a connector with strings is missing from `ConnectorId`. Both name the line to add.

## Options considered

- **One PR per step** (as the audit suggested): Alex asked for one PR per finding, so the steps are commits of one PR.
- **Generating `ConnectorId` and `[[test]]`**: needs a generator run before `cargo`/`tsc` and a CI step to check it, for two lines per new connector. A failing test with the line to add costs less.
- **Keeping the exclusion in code with a comment**: the next connector of that kind (another commit source) would need core changes again.

## How

`server/src/{secret,net,imports,lib,accounts,merge_links,manifest}.rs`, `server/build.rs`, `connectors/{forge,calendar}/manifest.json`, `connectors/manifest.schema.json` (and the app's copy), `connectors/{strava,health}/server/`, `connectors/forge/i18n/`, `app/src/lib/connectors/manifest.ts`, `app/src/lib/i18n/`, `docs/CONNECTORS.md`.

## Consequences

- A new connector touches no core file except its `ConnectorId` line (if it has strings) and its `[[test]]` entry (if it has server tests), and tests point at both.
- The URL error codes changed name; the app reads them as core strings.
