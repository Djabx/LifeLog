# 0098. Reading a history again completes the events

- Status: implemented
- Date: 2027-01-02
- Related: [ADR 0056](0056-garmin-personal-api-connector.md), [ADR 0087](0087-garmin-health-data.md), [ADR 0097](0097-one-table-of-units.md)

## Context

Garmin reads an event once. When its tile lacked a field, or had one in a unit that was not understood, the value was left out for good: the only way to get it was to link the stream to a new tile, and leave behind the notes and the values typed in the first one. "Purge and reimport" (forges, calendars) is not an answer: it puts the events back as the source gives them, so what the person changed is lost, and it needs ids with an epoch, which Garmin's do not have.

## Decision

- A connector whose ids have no epoch can declare `"reread": true` in its manifest. Its links then offer "Read the history again". A manifest never has both `reread` and `ids.epoch`: a link offers one of the two.
- Reading again only adds. An event already there gets the measures it has no value for, and its end when it has none (unless it was moved: the end would be that of another moment). A value that is there stays, whoever wrote it, and so do the note, the date and the name.
- What was deleted stays so: events in the trash are not touched, and those erased for good do not come back. For that, a past that was already read gets no new event at all: one that is missing from the tile was deleted, maybe in another tile before a merge. Only the days of an ordinary reading (the last 14) bring new or corrected events, as they do every hour.
- A value cleared by hand looks like a value never read, so it is filled again. The confirmation says so.

## Options considered

- Fill what is missing at every reading, without a button: a value cleared by hand would come back every hour, and only for the last 14 days.
- Write the values of the source over those of the event: it loses what was typed.
- Note in the event which values were cleared by hand: a column to sync for a rare case.
- Keep what each stream brings apart from the tile: a much larger change, studied on its own.

## How

- The route is the one of the reimport (`POST …/links/{link}/reimport`): with `reread`, the link's state keeps its cursor and gets `reset: true` and the next `epoch` (which plays no part in the ids here). The cursor is what tells a past already read from a first reading that was cut short, which goes on as usual.
- `connector::complete` holds the rule, for every connector. A reader calls it for the events it already knows while `reset` is true, and clears `reset` once the whole history is read (Garmin's health streams keep in it how far their own walk back went: `reset: { until, empty }`).

## Consequences

- A field added to a tile after the link was made can be filled too.
- No file is fetched again, and no webhook is called for the past.
- An activity added to Garmin Connect long after its date is not found this way.
- Changing the settings of the link, or merging its tile, while the history is read again gives up the completion: it has to be asked again. Until it is over, a value cleared by hand may be filled.
- The events completed are sent to every device, like any change.
- Steam and Lichess can offer the same with the flag and one call, if the need shows.

## Progress

- [x] the rule, Garmin, the button, tests (https://github.com/Djabx/lifelog/pull/465)
