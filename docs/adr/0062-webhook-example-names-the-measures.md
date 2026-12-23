# 0062. The webhook example names the tile's measures

- Status: implemented
- Date: 2026-12-23
- Related: ADR 0025 (star rating)

## Context

When an incoming webhook is created, the app shows `curl` examples once. None shows how to send measures, so the user of a tile with measures has to find the body format in the README and type the names by hand.

## Decision

When the tile has measures, one example sends a JSON body that names every measure with a sample value (10, or 4 for a star rating) and a note. For an instant tile it replaces the note-only example; for a period tile it is added, on `action=stop`.

## Options considered

- A line in the existing examples (chosen): nothing new on the screen for tiles without measures.
- A separate documentation block listing the measure names and ids: more to read, and still to be turned into a command.
- Sample values from the last entry: more code for no clear gain.

## How

`app/` only: `hookExamples` takes the tile's fields; the server already accepts measures by name. Unit tests and a screen test.

## Consequences

The example is built when the webhook is created, from the measures saved at that time. Outgoing webhooks show no example and do not change.

## Progress

- [x] Implementation and tests (#398)
