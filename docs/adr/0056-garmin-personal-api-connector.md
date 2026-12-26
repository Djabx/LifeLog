# 0056. Garmin activities, read with a personal key

- Status: implemented
- Date: 2026-12-22
- Related: SPEC section 8.2, PR #387

## Context

Alex wants outings to reach LifeLog by themselves, instead of importing files. Three services were compared on 2026-12-22, from the simplest to the hardest:

- **Garmin** opened a [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/) in autumn 2026: anyone makes a key for their own Garmin Connect account. The key (valid 30 days to one year) is exchanged for a 24 h access token. It gives the list of activities and the original file of each. Its FAQ leaves long-term personal storage of the data to the user.
- **Strava** has an OAuth 2 API, but since June 2026 it needs a paid subscription, and its [API policy](https://www.strava.com/legal/api_policy) forbids keeping data longer than 7 days, with no exception for one's own data.
- **Komoot** has no public API: only device makers get one.

A self-hosted server also has no fixed public address, which makes OAuth callbacks awkward. A pasted key needs none.

## Decision

Add a live, server-only connector `garmin` on the generic accounts (like Steam): the account is one secret, the personal key. Each kind of activity (runs, rides, walks, hikes, swims, gym, winter sports, water sports, others) is a stream. Each activity becomes one event with its measures, and its trace is attached.

## Options considered

- **Strava API**: dropped, its terms contradict an app whose point is to keep the data. The import of the Strava export stays.
- **Komoot through its private API**: dropped, it needs the account's password and can break any day. GPX import stays.
- **Unofficial Garmin login** (e-mail and password): dropped now that an official key exists.
- **One tile per exact Garmin type** (trail running, track running…): dropped, too many streams. The exact type is kept in `event.source`.
- **Reading measures from the FIT file**, as the Strava import does: dropped, the activity list already has them, so the whole history arrives in a few requests. The file only brings the trace.

## How

- `connectors/garmin/`: manifest, strings, fixtures, `Reader`. No table changes.
- Kinds: the service's own list of types and parents (`activityTypes/simple`) says which kind an activity is, no table of types in the code.
- Measures go to the tile's fields by unit (km, min, m, kcal, bpm), so an existing tile works as well as a new one.
- The first reading takes the whole history. The next ones look 14 days back, since a watch may sync late.
- Traces are fetched after the events, newest first, at most 200 per reading; what is left waits in the link's `state`. A reading stops fetching when the account's links change, so that the change is read at once.
- `dedupe`: group `outing`, highest rank. An outing already there from Strava, a file or Apple Health is linked to the Garmin event as the same fact, and its trace is not fetched twice.
- Merging duplicates now also moves what was already linked to the event that goes: with three sources, a link could point to an event that is itself linked, and the app would show the outing twice.
- Attaching a trace is shared with the Strava import (`traces::attach`).
- Tests: a fake Garmin server (key, history, paging, kinds, traces, duplicates, errors).

## Consequences

- The key expires after one year at most: the account then shows an error that says to make a new one, add the account again and link it to the same tiles (event ids do not depend on the account, so nothing comes twice).
- Garmin does not publish its rate limits: a 429 stops the reading and the next rounds wait longer.
- An activity renamed or corrected in Garmin Connect after it was read is not updated.
- Only written against Garmin's published API description and the fake server until a real key is used.
- Health data (sleep, steps, weight, heart rate) is available with the same key: see [ADR 0087](0087-garmin-health-data.md).

## Progress

- [x] Connector, docs and tests (#387)
- [x] Replace the key of an account in place ([ADR 0071](0071-replace-the-secret-of-an-account.md))
