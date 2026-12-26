# 0087. Garmin health data are streams of the Garmin account

- Status: implemented
- Date: 2026-12-26
- Related: [ADR 0056](0056-garmin-personal-api-connector.md), [ADR 0063](0063-events-of-a-merged-tile-are-recognised.md), [ADR 0069](0069-a-reading-follows-changes-of-its-link.md), [#438](https://github.com/Djabx/lifelog/pull/438)

## Context

The Garmin connector reads activities only. The same personal key also gives what the watch and the scale measure every day: nights, steps, weight, resting heart rate. Until now they only came with an Apple Health export, by hand.

They differ from activities in two ways: they are asked for by range of days, with a limit per request, and a figure can still change after it was read (the watch syncs late, Garmin recomputes a night).

## Decision

Four more streams of the Garmin account, ticked like the kinds of activity, with the same `what` setting:

| `what` | One event per | Measure |
|---|---|---|
| `sleep` | night, from falling asleep to waking up | time asleep (`min`) |
| `steps` | finished day, at noon | steps (no unit) |
| `weight` | weighing | weight (`kg`) |
| `resting_heart_rate` | finished day, at noon | heart rate (`bpm`) |

- The day in progress is left out: a total that grows all day would be an event that never settles.
- The last 14 days are read again each time, and an event whose figures changed is **updated**: its note, its other measures and the sources it was linked with stay. Events in the trash or erased for good stay out, as everywhere.
- The first reading brings the past, newest first, and ends when two years in a row hold nothing. Where it stopped is kept in the link's `state`, so a long history cut short goes on at the next reading.
- A stream may say `span: true` in the manifest: the tile made from it keeps periods.

## Options considered

- Every heart rate sample: thousands of events a day, for which the journal is not made. The resting heart rate is the figure that is followed over time.
- Today's steps, updated every hour: 24 writes a day to sync to each device for one number.
- Never updating, as for activities: a night synced in two parts would stay wrong for good.
- A connector of its own: the same key would have to be typed twice.

## How

- `connectors/garmin/server/health.rs`: the endpoints (`dailySleepSummariesByDate`, 31 days at most; `v2/dailysummaries`, one year; `weight/range`), the walk back, the add-or-update.
- `connectors/garmin/manifest.json`: four streams; the `traces` setting only shows for activities.
- `connectors/manifest.schema.json`, `app/src/lib/connectors/streams.ts`: `span`.
- `server/src/connector.rs`: `events_by_ids`, moved from the Apple Health connector since two connectors use it.
- Tests: the fake Garmin API answers the three endpoints with their limits.

## Consequences

- An account that only feeds health tiles never asks for the activities, and the other way round.
- A history that ended more than two years ago (a scale that broke) is not found: looking further would cost everyone hundreds of requests for nothing.
- A measure typed over by hand is replaced if Garmin later corrects the same day.
- An account with both an Apple Health import and Garmin on one tile gets one fact per night or day when they start within ten minutes of each other, and two otherwise (two devices rarely agree on when a night began).
- Written from Garmin's published API description; not tried with a real key yet.

## Progress

- [x] server reading and tests
- [x] streams, strings, schema
- [x] documentation
- [ ] seen working with a real key
