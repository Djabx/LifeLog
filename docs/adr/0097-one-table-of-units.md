# 0097. One table of units, read by the app and the server

- Status: implemented
- Date: 2027-01-01
- Related: audit finding `ARCH-27` (`audit/architecture.md`), [ADR 0056](0056-garmin-personal-api-connector.md), [ADR 0087](0087-garmin-health-data.md), [ADR 0093](0093-one-rule-for-what-adds-up.md)

## Context

The unit of a measure is a free text. The picker writes UCUM codes (`[mi_i]`, `[lb_av]`, `/min`, `{steps}`), a person can type their own ("mi", "pas"), and a source has its own words ("count/min"). Each part of the code that read a unit had its own list of plain names: a Garmin weight never reached a field that the picker had made in pounds, two tiles in miles could not be merged with one in kilometres, and nothing said so. Other connectors did not look at the unit at all: Apple Health wrote kilograms into a field in pounds, Steam minutes into a field in hours.

## Decision

- `connectors/units.json` is the only list of units: for each one its UCUM code, the other ways it is written, its family, its factor in the family, and whether its values add up over a period.
- The app (`lib/domain/units.ts`) and the server (`src/units.rs`) read it, and offer the same functions: which unit a text names, the factor between two units, and the factor for a field already chosen. Code that reads the unit of a measure goes through them and keeps no list of names.
- The stored units do not change: a tile keeps the text it has, and its meaning is looked up.
- A value is converted to the unit of its field. When both units are known and do not convert, the value is left out: a missing number is better than a wrong one. A unit that the table does not know, or no unit, says nothing against a field chosen by the person or by its place: the value goes as it is, as before.
- The manifests, the templates and the picker write codes of the table (a test checks it).

## Options considered

- Add the UCUM codes to each list: smaller, but the next list forgets them again.
- Rewrite the stored units to their code: a migration on every device and server, and it would change what the person typed.
- A full UCUM library on each side: far more than the thirty units in use, and it does not know "pas" or "bpm".

## How

- `server/`: `units.rs`, `Db::tile_field_units`. Garmin picks the fields by unit; Steam gives the minutes to the first field that counts time, else to the first one whose unit says nothing; Lichess converts by position; Apple Health converts to the field chosen, and reads the units of the export with the table.
- `app/`: merges, the import of traces (so Strava too), the browser reading of Lichess and the rule of what adds up use the table. The Apple Health screen only offers the fields that can hold a value.
- Calendars and forges bring no measure: nothing to do.

## Consequences

- A new unit is one line of the table, known everywhere at once.
- What was read before stays as it is: an event already there is not filled afterwards. Apple Health corrects its values when the file is imported again; Garmin reads an event once, so its history only comes with its values in a new tile linked to the stream.
- °F is known but does not convert with °C (that takes more than a factor), so such a value is left out.

## Progress

- [x] table, both readers, connectors, tests (https://github.com/Djabx/lifelog/pull/463)
- [x] filling the events already read, in the same tile: [ADR 0098](0098-reading-a-history-again-completes-the-events.md)
