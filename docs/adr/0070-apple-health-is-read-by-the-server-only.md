# 0070. Apple Health is read by the server only

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `ARCH-18`, [ADR 0066](0066-app-imports-follow-the-common-rules.md)

## Context

The app and the server each had a reader for Apple Health exports. Since 2026-12-10 the screen only sends the file to the server, and nothing but tests called the reader of the app: about 600 lines that repeated the parser, the grouping rules and the unit conversions of `connectors/health/server`. The manifest and the SPEC still said that the app reads the file on its own.

## Decision

Apple Health is read by the server only, in `connectors/health/server`. The reader of the app is deleted. The connector's app module keeps what the screen needs: names, icons and measures of the types, the remembered choices (and how they follow a merged tile), and the calls to the server. Without a server, the app says that one is needed, as it already did.

## Options considered

- Use the reader of the app again in standalone mode: an export can hold gigabytes of XML, which is a lot to ask of a phone, and two readers must stay identical. Alex chose not to.

## How

Delete `collect.ts`, `file.ts`, `importItems`, `healthItems` and `importInBatches` with their tests; `import.browser: false` in the manifest. `importItems` is now optional in a connector's `import.ts`. Tests that need an event read from Apple Health add it as a sync does (`app/src/test/imported.ts`).

## Consequences

One reader to maintain. Standalone mode has no Apple Health import: this was already the case. Events imported earlier, on any path, are not touched, and the server recognises them (same ids).

## Progress

- [x] Reader of the app deleted, manifest, tests, docs ([#416](https://github.com/Djabx/lifelog/pull/416))
