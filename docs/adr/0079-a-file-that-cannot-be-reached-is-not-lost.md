# 0079. A file that cannot be reached is not lost

- Status: implemented
- Date: 2026-12-26
- Related: audit finding `UX-8` (`audit/ux.md`)

## Context

In server mode, a device does not hold every file: the content of a route or photo added elsewhere is read from the server when it is opened. `fetchFile` answered `null` for "the server does not have it" and for "the server did not answer", so offline the app said "its content is no longer on this device", as if the file were lost. Nothing showed while a file was being read, and there was no way to try again.

## Decision

Reading a file ends in one of three ways: its content, `gone` (the server answers 404, or there is no server) or `away` (the server did not answer, answered an error, or the session has ended). `away` has its own sentence, which says the file is not on this device and the server did not answer, with a Retry button on the reading page and in the full-screen viewer. Both say "Loading…" meanwhile.

## Options considered

- Test `navigator.onLine`: wrong when the phone has a network but the home server is out of reach, the common case for a self-hosted server.
- Retry by itself when the network comes back: more moving parts for a page that is open for a few seconds; the button is enough.
- Say that the file is on the server: not certain, an upload can be refused for lack of room.

## How

`app/`: `fetchFile` (`lib/sync/client.ts`), `fileBytes` and `downloadAttachment` (`lib/attach.ts`), `routeOf` (`lib/routes.ts`), `TraceHero.svelte`, `TraceViewer.svelte`, key `attach.err.away` in both languages. Tests: the three outcomes, and a retry on the reading page and in the viewer.

## Consequences

The miniatures of the journal and the preview inside the entry form stay silent when a file is out of reach: they are extras. An app started while a proxy answers for a stopped server (502, 503) stays in server mode, as it does offline.

A file the other device has not sent yet, or that the server refused for lack of room, also answers 404 and reads as `gone`: the server cannot tell it from a lost one.

## Progress

- [x] code and tests
- [x] audit row set to `fixed`
