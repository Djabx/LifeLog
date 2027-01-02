# LifeLog: specification v0.1

*Status: v1 implemented, 2026-11-25. Differences between the initial spec and the code are listed in [section 11](#11-implementation-differences-v1).*

Decisions taken and questions still open are in [section 10](#10-decisions-and-open-questions).

---

## 1. Vision

LifeLog turns everyday life events into statistics and achievements, like in a video game. You declare **tiles** ("cigarette", "running", "trip to the toilet"), log **events** in one gesture, and the app shows:

- the time elapsed since the last occurrence ("6 months without a cigarette");
- the number of occurrences over a period, streaks, records;
- **achievements** unlocked when a milestone is reached.

Founding constraints:

| Constraint | Consequence |
|---|---|
| Works standalone, offline | All logic and data live in the client. The server is never required. |
| Easy export | The export format is a standard SQLite file that any tool can open. |
| Reimport into a self-hosted server | The same file imports into the server, and import is idempotent. |
| Rust backend | axum + sqlx server. |
| Pluggable storage | PostgreSQL (Alex's NUC) or SQLite (lightweight install). |

## 2. Users and use cases

There are two ways to use LifeLog, each with **its own front end**:

- **Solo mode**: the PWA published on **GitHub Pages**, open to everyone. No server, no account. Data stays on the device, and you export a backup from time to time.
- **Self-hosted mode**: a LifeLog server (for example on Alex's NUC) serves **its own PWA** and syncs devices. One server hosts **several users**, each with their own data, signed in with SSO or a passkey (see 5.5).

A front end is never wired to another one's backend (no CORS). To move from solo to self-hosted mode, you export your data from the GitHub Pages version and import it into the server's PWA.

LifeLog is an **app for yourself**, not a showcase: nothing is shared or published.

## 3. Features

### 3.1 MVP (v1)

**Tiles**
- Create, edit, archive a tile: name, icon (emoji), colour, **polarity** (good / bad / neutral).
- Pick the **main display mode**:
  - *abstinence*: "time since last time" (cigarette);
  - *frequency*: "how many times" per day / week / month (running).
- Optional **measures**, one or more per tile, each with its name and unit: running = distance (km) + duration (min), blood pressure = systolic + diastolic (mmHg), sleep = duration (h). A measure in the unit `★` is a **star rating** (whole number 0 to 5): shown as five tappable stars in the entry dialog and as ★★★☆☆ in the journal, never required (so a calendar show can be rated long after, and `+1` still saves at once), averaged like any measure. It is stored as a plain number, so sync, export and import are unchanged. The tile form offers « Add a star rating ». The dialog of a past event asks for every other measure, except those the event was saved without (its source does not know them, or the measure is newer than the event): these can stay empty ([ADR 0059](adr/0059-linked-events-show-all-sources.md)).

**Events**
- Log an event in one gesture (button on the tile's card). Timestamp = now.
- Change the time afterwards ("I forgot to log it this morning"), add a note or the measures.
- Delete an event: it goes to the trash (Settings), restorable for 30 days, then erased for good.

**Dashboard**
- One card per tile, with the main statistic shown large and updated live ("182 d 4 h without 🚬").
- Human-friendly durations: "6 months", "3 weeks and 2 days".
- **Search** (🔍): filters the tiles by name, tag and source, and lists under them the events of every tile whose note matches, newest first (20, then 50 more at each tap), ignoring case and accents. Each word is in the note or in the tile's name, at least one in the note; it takes two letters. A past event opens on its reading page and back returns to the results; a planned or running one opens its form ([ADR 0086](adr/0086-search-the-events.md)).

**Per-tile statistics**
- History (list and heatmap-style calendar).
- **Map of every route** ([ADR 0088](adr/0088-a-map-of-every-route.md)): once an entry has a GPS trace, a button on the home screen opens one heat map of all of them, coloured by how many outings went along each stretch. It can be narrowed to one sport (one tile) and to a period: the last twelve months, a year or one of its months; a tap (or Enter, for what is at the centre: the arrow keys move the map, + and − zoom, [ADR 0091](adr/0091-the-maps-work-with-the-keyboard.md)) lists the outings of that place. It opens on the area visited most; zoomed far out, each place shows as a dot with its number of outings, and a tap goes there. Each file is read once on the device; two linked events count as one outing.
- **Reading an entry** ([ADR 0061](adr/0061-reading-page-for-an-entry.md)): in a tile with measures, a length or routes, a tap in the journal opens a reading page (route, figures, average speed when there is a distance in km and a duration, note, comparison with the month's average, neighbouring entries as bars, files), and the pencil opens the form. A swipe, the buttons, the bars or the arrow keys move to the next entry. The focus goes to the entry's date, and back to its line in the journal ([ADR 0081](adr/0081-focus-follows-the-reading-page.md)). The journal of these tiles is grouped by month. Other tiles open the form directly, as do planned, running and incomplete entries.
- Current streak and record: longest abstinence, longest run of consecutive days with at least one event.
- The period (day, week, month, year) and the measure (or the number of events; the length, for a period tile) are picked at the top of the statistics tab and set everything below: the figures (total, running period, previous one, average and highest period), the chart and the calendar. The figures of a measure that does not add up (a weight) are averages instead. The chart draws bars of totals for the events and each measure that adds up, and curves of averages for the others, with their values written and a dashed line over empty periods ([ADR 0090](adr/0090-bars-of-totals-for-measures-that-add-up.md)). The tab opens on the measure the tile shows, if any. Record and streaks always count days ([ADR 0089](adr/0089-the-statistics-follow-the-picked-period-and-measure.md)).
- A measure in minutes or hours reads as a duration ("1 h 03") wherever it shows: tile, journal, statistics table and curves ([ADR 0082](adr/0082-a-measured-duration-reads-as-a-duration.md)).

**Month and year overview** ([ADR 0085](adr/0085-month-and-year-overview.md))
- Opened with 📊 on the home screen, never announced (no notification, badge or banner).
- One card per tile that has entries in the month (or year) or in the previous one: number of entries (average length for a period tile), totals of the measures that add up (distance, duration, volume, energy, money, counts, those without a unit unless the tile shows an average, or those the tile totals: the rule of the statistics tab, [ADR 0093](adr/0093-one-rule-for-what-adds-up.md)) and averages of the others (ratings are left out), bars per week of the month or month of the year, and the difference with the previous period, written without judgement. A period in progress is compared with the same elapsed part of the previous one; nothing is compared with a time before the tile's first entry.
- Highlights (six at most): the longest break from a "bad" tile, the record outing or longest period, and on a year the busiest month.
- Filtered by the home screen's chips (the same ones, in the same order, Favorites included; it opens on the chip chosen on the home screen), the choice kept when coming back from a tile ([ADR 0092](adr/0092-the-overview-keeps-its-tag-in-the-address.md)); arrows go back to earlier periods. Archived and trashed tiles and planned events are left out. Works without a server.

**Achievements**
- Predefined milestones depending on the mode:
  - abstinence: 1 d, 3 d, 1 wk, 2 wk, 1 month, 3 months, 6 months, 1 year, 2, 3, 5, 10 years, then every 5 years;
  - frequency, "good" tiles only: 1, 10, 50, 100, 500, 1000 occurrences; streaks of 7, 30, 100 days;
  - goal kept: whatever the type.
- An occurrence of a "bad" tile never earns a trophy: what gets rewarded is the time held without it.
- Trophies can be switched on or off per tile (column `tile.achievements`: NULL = depends on the type, 0 = no, 1 = yes). Default: on, except for a "neutral" tile (measurements such as blood pressure).
- Tile size on the home screen, chosen per tile (column `tile.size`: NULL = automatic, otherwise `small`, `normal`, `wide`, `tall`). Automatic: wide for abstinence and for tiles with measures (last value and curve), tall for a goal of 15 or less (tally marks), normal otherwise. 6-column grid on phones (12 on large screens): small = 2, normal or tall = 3, wide = the whole row (6 on large screens).
- Planned events: an event dated in the future only counts once its date has passed. It is created in one go (the ▾ menu of the +1, or the Plan button on the tile page). Its measures are optional while it is planned. Once past, if measures are missing (it was created before its date), it is "to complete": you record its values, postpone, or remove it (didn't happen).
- Optional countdown per tile (column `tile.show_next`: NULL or 0 = no, 1 = yes). The tile and the tile page then put the next planned event forward ("in 1 month", date and note), or "Nothing planned". For concerts or appointments, the future matters more than the past.
- What the tile shows large, chosen per tile (column `tile.display`): NULL = automatic, otherwise `since` (since when), `count` (number of times), `span` (how long, for a period tile), `next` (how long until), `avg` (average), `goal` (goal), `measure:<field id>:last` (last value of a measure) or `measure:<field id>:sum:<day|week|month>` (total of a measure over the period). Only the choices that make sense for the tile are offered, each with a preview computed from its real data. Automatic: the duration for a period tile, time since for abstinence, the measures, the goal, the countdown when there are only planned events, otherwise the number of times. A choice that no longer applies (goal or measure removed) falls back to automatic. Choosing "since when" or "number of times" also sets `display_mode` (the trophies), and "how long until" sets `show_next`, for earlier versions of the app.
- Calendars linked to a tile (shows, concerts): a calendar's events become the tile's events, planned if they are upcoming. Three sources: a public link (`webcal://`, e.g. iCloud's "Public Calendar") or a CalDAV account (iCloud with an app-specific password, Nextcloud…), re-read by the server every 30 minutes, or an `.ics` file imported on the device (no server). See 8.3.
- Outgoing webhooks (server mode): on each event of a tile, the server calls addresses set in its settings (n8n, Home Assistant, Discord, Slack, Mattermost, ntfy). Signed JSON or a readable message, retried for a day. See 5.6.
- Period tiles, with a start and an end: sleep, fasting, work (column `tile.span`: NULL or 0 = no, 1 = yes; column `event.ended_at`, NULL while the period is running). The tile has a Start button, then Stop, and shows a live timer. Start and end can also be entered afterwards. A period counts for the day it ends (a night counts for the morning). Statistics in durations ("7 h 25", never seconds nor days): last, average, longest, average start and end times, the latest periods as bars on a shared time axis. The goal applies to the total time (`goal_count` in minutes).
- Achievements are **computed** from events, never stored as the truth (see 4.3).
- An in-app notification when an achievement is unlocked while the app is open.

**Data**
- SQLite (`.lifelog.sqlite`) and JSON export.
- Import of an exported file, merged without duplicates.
- Works 100% offline after the first visit. Installable on the home screen.

**Goals**
- Optional, on any tile, good or bad: "at most 5 cigarettes a week", "at least 3 runs a week". When the last finished period missed an "at least" goal, the "time since" tile turns red ("Time to resume") until something is done again in the running period ([ADR 0068](adr/0068-time-to-resume-ends-with-the-first-event.md)).
- Progress shown for the current period, and related achievements ("4 weeks in a row within the goal").

**Interface**
- French and English from v1, defaulting to the browser language.

**Sync (self-hosted mode only)**
- Sign in with a passkey or SSO (see 5.5) on the PWA served by the server.
- Automatic sync at startup, when back online, and after each change (with a debounce delay).

### 3.2 Later (not in v1)

- Custom achievement milestones per tile.
- Reminders and push notifications (needs the server for Web Push).
- Shortcuts: app icon quick actions, widget, Share Target.
- Tile tags / categories.
- Import from other apps (generic CSV).
- Third-party data sources, inbound only: Garmin, Strava exports, GPX/FIT files (see [section 8](#8-future-integrations)).

### 3.3 Out of scope

- Social network, public sharing, leaderboards, publishing to other services. LifeLog is an app "for yourself".
- Outbound integrations: third-party services are only data **sources**.
- Any dependency on a third-party service (analytics, proprietary cloud). The only exception is the OpenStreetMap background of the route viewer and the route map, off until the person turns it on ([ADR 0060](adr/0060-trace-viewer-full-screen.md)).

## 4. Data model

### 4.1 Principles

- **UUIDv7 identifiers** generated by the client. They are unique without coordination and sortable by time, which makes merging exports and syncing trivial.
- **Instants in UTC** (ISO 8601, milliseconds) + **local UTC offset** at the time of the event, so that "Tuesday 11 pm in Tokyo" stays Tuesday in the statistics.
- **Soft delete** (`deleted_at`): moving to the trash is a change like any other, and it propagates through sync and import.
- **Permanent erasure** (trash emptied by hand or after 30 days): rows are really deleted, on the device as on the server. Only the random identifier of the erased row remains, in the `purge` table (with the source table and the timestamp), to propagate the erasure and refuse to let a lagging device bring it back. Erasing a tile takes its fields and events with it. Exports don't contain `purge`. An erasure can be **lifted**: when an import brings back items that were erased, the person chooses which to restore (by tile). The lift is the same `purge` row, newer, with `lifted = 1`; it syncs like any change and erasing again sets it back to 0. One row per erased id, so nothing accumulates.
- **Every syncable row** carries `updated_at` (hybrid logical clock, see 5.2) and `device_id`.
- The **same schema** is used in the client, in the export file, and (types aside) on the server.

### 4.2 Schema (SQLite, client and export)

```sql
-- Metadata of the database / exported file
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- expected keys: schema_version, app_version, device_id,
--                exported_at (export files), created_at

CREATE TABLE tile (
  id           TEXT PRIMARY KEY,          -- UUIDv7
  name         TEXT NOT NULL,
  icon         TEXT,                      -- emoji
  color        TEXT,                      -- #RRGGBB
  grp          TEXT,                      -- legacy single group, mirrors the first tag
  tags         TEXT,                      -- JSON array of tag names (several per tile); NULL = read grp
  polarity     TEXT NOT NULL CHECK (polarity IN ('good','bad','neutral')),
  display_mode TEXT NOT NULL CHECK (display_mode IN ('abstinence','frequency')),
  goal_kind    TEXT CHECK (goal_kind IN ('max','min')),  -- NULL = no goal
  goal_count   INTEGER,                   -- e.g. 5
  goal_period  TEXT CHECK (goal_period IN ('day','week','month')),
  sort_order   REAL NOT NULL DEFAULT 0,
  archived_at  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,             -- HLC
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);

CREATE TABLE event (
  id           TEXT PRIMARY KEY,          -- UUIDv7
  tile_id   TEXT NOT NULL REFERENCES tile(id),
  occurred_at  TEXT NOT NULL,             -- UTC instant
  tz_offset    INTEGER NOT NULL,          -- minutes, e.g. +60 for Paris in winter
  measures     TEXT,                      -- JSON { "<field_id>": 5.2, … }, NULL if no measure
  note         TEXT,
  ended_at     TEXT,                      -- end of a period (period tile), NULL for an instant or while running
  source       TEXT,                      -- JSON { calendar, feed, cal, uid, note } if the event comes from a calendar (8.3), NULL otherwise
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,             -- HLC
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);
CREATE INDEX event_by_tile_time ON event(tile_id, occurred_at);

-- Measures defined for a tile (0, 1 or more)
CREATE TABLE tile_field (
  id           TEXT PRIMARY KEY,          -- UUIDv7, key used in event.measures
  tile_id   TEXT NOT NULL REFERENCES tile(id),
  name         TEXT NOT NULL,             -- "Distance", "Systolic"
  unit         TEXT,                      -- UCUM code from the picker (km, min, mm[Hg]…) or free text
  sort_order   REAL NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,             -- HLC
  deleted_at   TEXT,
  device_id    TEXT NOT NULL
);

-- Local to the client, never exported nor synced
CREATE TABLE sync_state (
  server_url   TEXT PRIMARY KEY,
  cursor       INTEGER NOT NULL DEFAULT 0, -- last server_seq received
  last_sync_at TEXT
);
```

**Decided**: no `achievement` table. Achievements are derived from events and milestones (see 4.3). If we ever want to remember "seen / not seen" for notifications, it will be a local, non-synced table.

### 4.3 Achievements and statistics: computed, not stored

Storing an achievement creates a second source of truth. If an event's time is corrected, a stored achievement becomes wrong. So everything is computed from `event`:

- **Current abstinence** = `now - max(occurred_at)` over non-deleted events.
- **Abstinence record** = the largest gap between two consecutive events (or between the last one and now).
- **"6 months without" achievement** = unlocked if a gap ≥ 6 months exists. *Active* if it is the current gap, *historical* otherwise.
- **Day streak** = consecutive local days (via `tz_offset`) with at least one event.

**Measures.** An event's values are stored as JSON in `event.measures`, keyed by the field's `id`. An event thus stays a single row, which keeps sync and merging simple. Queries go through `json_extract` (SQLite) or `jsonb` (PostgreSQL). Derived values (pace = duration / distance) are computed, not stored. Units follow the **UCUM** codes, the standard used by FHIR and Open mHealth (see section 10). What a unit means (its other names, what it converts to, whether its values add up) is in one table, `connectors/units.json`, that the app and the server both read: a value brought by a source or a merge is converted to the unit of its field, and left out when it cannot be ([ADR 0097](adr/0097-one-table-of-units.md)).

The expected volumes (a few thousand events per tile per year) allow computing everything on the fly in SQL or in memory. A cache will be added if measurements justify it.

### 4.4 Server schema (PostgreSQL and SQLite)

Same tables as the client, with these differences:

| Column | Client SQLite | Server |
|---|---|---|
| added | | `user_id TEXT NOT NULL REFERENCES app_user(id)`, primary key `(user_id, id)` |
| added | | `server_seq BIGINT` (per-server sequence, updated on every write) |

**Decided during implementation**: identifiers and dates stay `TEXT` on PostgreSQL too (UUIDs and ISO 8601 as strings). The server thus runs exactly the same SQL queries on both engines (sqlx's `Any` driver), and a row makes the client → server → export round trip without conversion. Migrations live in `server/migrations/{postgres,sqlite}` as `NNNN_name.sql`: `build.rs` lists them (the version is the file's number, both dialects must have the same files, numbered from 1 without a gap), each file runs whole in one transaction, and `lifelog_migrations` keeps its checksum (a file edited after it was applied is reported in the log, not run again). The app's local database has the same for what adding a column cannot do: `db/upgrades.ts`, steps remembered by `PRAGMA user_version` ([ADR 0009](adr/0009-migrations-from-file-names.md)).

Server-only tables, never exported:

```sql
CREATE TABLE app_user (
  id           TEXT PRIMARY KEY,
  display_name TEXT,
  created_at   TEXT NOT NULL
);

-- One row per sign-in method linked to the account
CREATE TABLE identity (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('oidc','passkey')),
  provider     TEXT NOT NULL,    -- OIDC provider name in the config, or 'passkey'
  subject      TEXT NOT NULL,    -- OIDC `sub` claim, or the key's identifier
  label        TEXT,             -- shown under "Sign-in methods"
  credential   TEXT,             -- serialized WebAuthn passkey (public key)
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  UNIQUE (provider, subject)
);

CREATE TABLE session (
  token_hash TEXT PRIMARY KEY,   -- SHA-256 of the cookie
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE api_token (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE, -- only the hash is stored
  scope        TEXT NOT NULL,        -- webhook, events:write or export:read
  tile_id   TEXT,                 -- token limited to one tile (webhook)
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);
```

The server's SQLite backend uses the same schema (`REAL` and `INTEGER` instead of `DOUBLE PRECISION` and `BIGINT`).

## 5. Export, import and sync

### 5.1 Export format

**Main format: SQLite file** `lifelog-YYYY-MM-DD.lifelog.sqlite`.

- It is rebuilt from scratch on every export, from the same schema in the app and on the server: it is *not* a copy of either database. Local tables (`sync_state`), accounts, tokens and credentials never go in, and no free page of the real database can leak erased rows.
- The tables that carry the data are `meta`, `tile`, `tile_field` and `event`, and the user's settings `source_look` (the name and icon of each source) and `tag_order` (the order of the tag chips, and the tags no tile holds), with their `updated_at` and `device_id`. They are what an import reads: data is inserted or updated by last writer, and the settings are merged the same way, so importing a file twice changes nothing and a newer value on the device stays ([ADR 0041](adr/0041-settings-travel-in-exports.md)). A file made before 0.46 has neither table (or a readable `source_look` with no stamp, which is not read) and still imports.
- A **readable layer** sits next to them, for SQL and third-party tools: `tile_tag` (one row per tag), `event_measure` (one row per value, with its field and unit), `attachment` (the rows, not the files: those are in the `.zip` archive), and the view `v_event` (tile name, local time, duration of a period). It is built by a single SQL file, `exports/derived.sql`, which the app and the server both run, and it is ignored on import. Nothing in the trash goes into it.
- It opens with `sqlite3`, DB Browser, Datasette, Python, etc.
- `meta.schema_version` lets an old file be migrated on import. Version 1 files (counters were called trackers: `trackers`, `tracker_id`, the tile size under `tile`) still import. In JSON the keys decide, not the version: some builds made during the rename wrote `tiles` while still saying version 1.
- **Ticking streams** (Settings > External accounts, `StreamTicks`): each stream of an account is ticked on its own. While its tile is being made and linked, the box shows the tick and cannot be tapped again, and the other streams stay free, so two streams can be ticked one right after the other.
- **Home chips**: the home screen filters the tiles with chips (Favorites, one per tag, No tag, All). The order of the tag chips is the user's: Settings > Tags moves each tag up or down. Tags are created and deleted only in Settings > Tags (a tag may exist with no tile: no chip yet); the tile form and the Organize Tag dialog only pick among them (ADR 0031). It is kept in the synced table `tag_order` (one row per tag name in lowercase, `position`, display `name`, `deleted`; same last-writer rule as the other rows, exported with the data, never erased), so every device shows the same order; a tag with no row comes after the placed ones, in the order it first appears, and a renamed tag keeps its place. The tag a data source puts on the tiles it feeds (Apple Health, Strava, Lichess) shows the source's icon, the one chosen in Settings (`source_look`) or its default. In Organize, the same chips (except All) sit under All / None: one tap ticks every tile of that chip, on top of what is ticked already. With a mouse, a row of chips wider than the screen (home, Organize, overview, route map) scrolls with the wheel or by dragging it.
- **Missing files**: the `.zip` archive takes each attached file from the device or else from the server. When some cannot be had, the app says how many and why before downloading, and offers to export without them, to try again (when the server did not answer) or to cancel ([ADR 0084](adr/0084-a-backup-says-which-files-it-lacks.md)).
- **Progress**: while an export from Settings is prepared, a line says so, with the number of attached files read for the `.zip` ([ADR 0094](adr/0094-an-export-shows-its-progress.md)).
- **Partial export**: the app can export only chosen tiles (Organize > Export). The file is built from their live rows and files only: no trash, no deletion markers, no source names, no tag order.
- **Adding a format**: an entry in `EXPORT_FORMATS` (app, `lib/io/export.ts`) and a variant of `Format` (server, `export.rs`).

**Secondary format: JSON**, for readability and scripts:

```json
{
  "format": "lifelog",
  "schema_version": 2,
  "exported_at": "2026-11-25T07:40:00.000Z",
  "tiles": [ { "id": "…", "name": "Cigarette", "…": "…" } ],
  "events":   [ { "id": "…", "tile_id": "…", "occurred_at": "…", "…": "…" } ]
}
```

CSV is not an exchange format between LifeLog instances (it loses the relations). Its role is discussed in section 10.

### 5.2 Conflict resolution

The model is **last-writer-wins per row**, ordered by a **hybrid logical clock** (HLC) rather than by the wall clock:

- `updated_at` = `"<13-digit UTC ms>-<4-digit counter>-<device_id>"`, comparable as a plain string.
- An HLC stays monotonic even if a phone's clock is off by a few minutes, and breaks ties between two writes in the same millisecond.
- Merging an incoming row: keep it if its `updated_at` is greater than the local row's, otherwise ignore it.
- A column the incoming row leaves out keeps its stored value; only an explicit `null` clears it. An older app (a cached PWA) does not know the newest columns, so its rows never erase what newer devices wrote ([ADR 0001](adr/0001-sync-keeps-unknown-columns.md)).
- When an app update adds synced columns to the local tables, the next sync first pulls everything from the start and fills those columns where they are empty locally, then pushes.

Why this is enough here:
- Events are essentially **append-only**. Two devices each adding an event never conflict (different UUIDs).
- Real conflicts (renaming the same tile on two offline devices) are rare, and "most recent wins" is the expected behaviour.

**Decided**: no CRDT nor field-by-field merging. It would be more complex for almost no gain given the usage.

### 5.3 Importing a file

Import = **merge** with rule 5.2, row by row, in one transaction:

1. Read `meta.schema_version`, migrate in memory if the file is older, refuse it if it is newer than the app.
2. For each `tile`, then each `event`: insert if absent, replace if `updated_at` is greater.
3. Show a summary: "12 tiles, 3,402 events, 15 new, 2 updated".

Properties: **idempotent** (importing the same file twice changes nothing) and **commutative** (the order of imports doesn't matter). The same code imports a file into the PWA and sends it to the server.

### 5.4 Sync protocol

JSON HTTP API, versioned under `/api/v1`. Authentication described in 5.5.

| Method | Route | Role |
|---|---|---|
| `GET` | `/api/v1/health` | Server and schema version |
| `GET` | `/api/v1/changes?since=<cursor>&limit=500` | Rows with `server_seq > cursor`, plus the new `cursor` and `has_more` |
| `POST` | `/api/v1/changes` | Sends a batch of changed rows. The server applies rule 5.2 and returns the new `cursor` |
| `POST` | `/api/v1/import` | Sends a `.lifelog.sqlite` or JSON file (multipart). Same merge as `changes`. A SQLite file is untrusted: the server works on a private copy opened with `trusted_schema = OFF` and a page cap, refuses more than 500 schema objects, and quotes every name it builds into SQL (ADR 0015) |
| `GET` | `/api/v1/export?format=sqlite\|json` | Downloads all the account's data |
| `POST` | `/api/v1/tiles/{id}/events` | Adds an event (optional body: `occurred_at`, `ended_at` for a period, `measures`, `note`, `action`: `start`, `stop` or `toggle` for span tiles, also as `?action=`). For scripts. |
| `PATCH` | `/api/v1/connectors/{connector}/accounts/{id}` | Replaces the secrets of an account (an expired key, a changed password): the secret fields of the manifest's `form`, checked with the service. The account keeps its links and is read at once; a key of another account is refused (`accounts.other_account`) when the service can tell ([ADR 0071](adr/0071-replace-the-secret-of-an-account.md)) |
| `GET` | `/api/v1/connectors/calendar/accounts/{id}/streams` | The calendars an account offers (a CalDAV account: asked of the server; a published link: itself), each with the link settings that feed it (`calendar`, `name`) |
| `GET` | `/api/v1/blobs` | What the user stores and may store: `{ used, max, max_file }` in bytes (`max` 0 = unlimited) |
| `PUT` `GET` | `/api/v1/blobs/{sha256}` | Store the content of an attached file (the body must hash to the name; 25 MB max; `413` too big, `507` room full); read it, with `Range` (5.7) |
| `POST` | `/api/v1/import/strava` | Send a Strava export zip (raw body, 64 MB max); answers `{ id, summary }` with the activity types found. One waiting import per user; a restart forgets it (upload again, imports are idempotent) |
| `POST` | `/api/v1/import/strava/{id}/run` | Start it: `{ mapping: { <type>: { tile_id, fields } or { create } }, keep_files }` (the app fills `create.icon` from the connector manifest's `types`: running, cycling, swimming... each its own icon, Strava's own for an unknown type); `202`, `409` if already started. Event ids are deterministic, so re-importing never duplicates, and trashed or erased events stay gone; an activity whose figures are not those of the last import (another field, another unit) takes the new ones, except where the person changed something: their note, date, end and values stay, and a value they cleared stays cleared (unless an import in between left its field out); an activity that came with a merged tile is recognised and left as it is ([ADR 0064](adr/0064-calendars-and-strava-after-a-merge.md)) |
| `GET` | `/api/v1/import/strava/{id}` | Progress: state (`analyzed`, `running`, `done`, `failed`), counts, files kept or dropped (room full) |
| `POST` | `/api/v1/import/health` | Send an Apple Health export (`export.zip` or `export.xml`, streamed to disk, 4 GB max); answers `{ id, scan }`: the types found (key, count, first/last date, sources, unit). One waiting import per user |
| `POST` | `/api/v1/import/health/{id}/run` | Start it: `{ mapping: { <type key>: { tile_id, fields: { <slot>: <field id> } } or { create }, aggregation: each / day-sum / day-avg, span }, filter: { from, to, sources }, restore_erased? }`; `202`, `409` if already started. Event ids and the rules (one event per sample, a day of steps added up, the night's sleep joined…) are those the app used, so a re-import never duplicates and trashed or erased events stay gone, unless `restore_erased` is true: the erasure of the samples the file brings back is then lifted (the lift syncs to the devices) and they are written again; the trash is left alone |
| `GET` | `/api/v1/import/health/{id}` | Progress: state, counts, samples left out, and the tiles and fields it created |
| `GET` `POST` | `/api/v1/outhooks` | Outgoing webhooks (without their secrets); add one (5.6) |
| `PATCH` `DELETE` | `/api/v1/outhooks/{id}` | Change (pause with `enabled: false`), delete with its history |
| `POST` `GET` | `/api/v1/outhooks/{id}/test`, `/api/v1/outhooks/{id}/deliveries` | Call now with a sample; the latest attempts |
| `POST` | `/api/v1/outhooks/preview` | What a webhook with the given settings would send, for a made-up entry filling every measure (nothing saved or called) |
| `POST` | `/hooks/{token}` | **Incoming webhook**: adds an event to the tile bound to the token. No header required, for tools that can only send a plain POST. Same body as above; `?action=start\|stop\|toggle` starts or ends a period. |

Client cycle:
1. **Push**: send the rows whose `updated_at` is later than the last successful push.
2. **Pull**: request `changes?since=cursor` in a loop until `has_more = false`, merge, save the `cursor`.
3. **Links** of the tiles merged on this device since: move and push the events that reached the merged tiles meanwhile ([ADR 0077](adr/0077-events-that-reach-a-merged-tile-late.md)), then `tiles/merge-links`, tried again at the next sync until the server answers ([ADR 0076](adr/0076-links-of-a-merge-made-offline.md)).
4. **Files**: send the contents the server does not have yet.

The server has no business logic (no achievement computation). It stores, merges and redistributes.

**Webhook security.** The token in the URL works like Slack or Discord webhooks (a "capability URL"): whoever knows the URL can add an event, and nothing else. The safeguards:
- **Unguessable**: 256 random bits (CSPRNG), `lt_` prefix so it can be spotted in a code repository or a log.
- **Stored hashed** (SHA-256): a database leak doesn't give away the tokens.
- **Minimal scope**: a webhook token can only add an event to **one** tile. No reading, no export, no editing.
- **Revocable** from the interface, with the last-used date shown.
- **HTTPS required** (handled by the reverse proxy) and per-token rate limiting.
- **Header variant**: `Authorization: Bearer lt_…` on `/hooks`, for tools that allow it. The token then doesn't show up in the reverse proxy's access logs (Caddy logs the full URL by default).

The worst case for a leaked URL is therefore spurious events on one tile. Delete them, revoke the token and create another one.

**Pushing events from outside.** An API token limited to one tile gives a webhook URL, for example `https://lifelog.example.com/hooks/lt_9f3a…`. Uses: an iOS or Android "I smoked" shortcut on the home screen, a Home Assistant automation, an NFC button, a `curl` in a script. The app shows `curl` examples once the URL is created; when the tile has measures, their body names each of them (with a sample value). The created event goes through the same merge as sync, and reaches devices on the next pull.

**Source looks.** The name and icon a user gives to a source of events (`hand`, `health`, `strava`, `lichess`, `forge:<account id>`, `cal:<calendar id>`) are rows of `source_look` (`id` = the source key, `name`, `icon`, `updated_at`, `device_id`), synchronised in `changes.source_look` with the same last-write-wins rule, with or without a server. They are never erased (a look is overwritten, empty means the default), at most 60 characters of name and 16 of icon, and carried by the full `.sqlite` and `.json` exports (not by a partial one). They overlay the name and icon the server knows for an account or a calendar. The `PATCH` routes that used to set a look on a calendar or a forge account are no longer used by the app.

### 5.5 Authentication (server mode)

**No username, no password.** Solo mode has no authentication at all. In self-hosted mode, two methods, which can be combined:

1. **Passkeys (WebAuthn)**, the default method. Nothing to configure for the host. The server only stores public keys. Rust library: `webauthn-rs`.
2. **SSO via generic OpenID Connect**, with **as many providers as wanted** (Google, Facebook, a personal IdP…). The server knows no provider hard-coded: each one is described in the configuration (issuer URL, `client_id`, `client_secret` file). Rust library: `openidconnect`.

All configuration goes through the NixOS module (see 6.4) or, without Nix, through environment variables and a TOML file. There is **no admin screen** in the interface.

Possible providers:

| Provider | Effort for the host |
|---|---|
| **Google** | Create an "OAuth client" in Google Cloud Console (free, about 10 min) and declare the callback URL `https://<server>/auth/oidc/callback`. No Google verification needed as long as only `openid email profile` is requested. |
| **GitHub, Microsoft, GitLab** | Same idea: register an application, copy the credentials. |
| **Facebook** | Possible, but more painful: partial OIDC support ("Limited Login"), and the Facebook app must be reviewed for accounts other than your own. |
| **Self-hosted IdP** (Pocket ID, Authelia, Authentik, Keycloak) | Ideal on a NUC: one account for all your services. Pocket ID is passkey-only. |

How it works:
- **No "owner" or admin role.** All accounts are equal. The server is driven by its configuration only.
- **Account creation**: a first successful sign-in creates the account, if registration is open. Who can register is controlled by the configuration:
  - `registration.enabled = false` closes all new registrations;
  - `allowRegistration` per OIDC provider limits registration to one population (for example, only accounts from your own IdP, while Google is used to sign in to an existing account);
  - a passkey alone only creates an account if passkey registration is open. Otherwise, it is added from an already signed-in account.
- After sign-in, the server opens a session with a `lifelog_session` cookie (`HttpOnly`, `Secure` as soon as the public URL uses HTTPS, `SameSite=Lax`, 90 days). `Lax` rather than `Strict`: with `Strict`, the browser would not send the cookie when coming back from an OIDC provider. Only the cookie's hash is stored.
- An OIDC sign-in is tied to the browser that started it: `/auth/oidc/<provider>/start` sets a 10-minute `lifelog_oidc` cookie (`HttpOnly`, `SameSite=Lax`, `Secure` on https, path `/auth/oidc`) holding the `state`, and the callback refuses (and removes the cookie) unless it matches. A callback link prepared by someone else therefore cannot sign a victim in as them (login CSRF, ADR 0014). When a sign-in fails, the callback sends the browser back to `/#/settings?auth_error=<code>` with a short code (`oidc.denied`, `oidc.incomplete`, `oidc.expired`, `oidc.other_browser`, `oidc.no_account`, `oidc.failed`); the app says it in its language and the detail only goes to the server log (ADR 0019).
- Several passkeys and OIDC identities can be linked to the same account (phone, computer, Google…).
- Each user can create **API tokens** from the interface: for automated backups (`export:read`) and to **push events** (`events:write`, webhook, see 5.4).

**The PWA is always served by its own server** (same origin). No CORS: the GitHub Pages PWA cannot connect to a self-hosted server. Data moves from one front end to the other through export and import.

### 5.6 Outgoing webhooks (server mode)

A tile can have up to ten addresses that the server calls when one of its events changes. Only the server sends them: an offline device couldn't, and each device would send the same call.

- **When**: `event.created`, `event.updated`, `event.deleted` (to the trash, or erased for good while live), and for period tiles `span.started` (a period without an end) and `span.stopped` (a running period gets its end). A whole period recorded at once is an `event.created`. Chosen per webhook.
- **Once**: every write goes through the merge, which queues the calls in the same transaction (`out_delivery`). The same row pushed by a second device is ignored by the merge, so it is never sent twice. Changes older than 7 days (a device syncing for the first time), imports and the first reading of a linked calendar call nothing.
- **Body** (format `json`): `{ "type", "timestamp", "data": { "tile": { id, name, icon }, "event": { id, occurred_at, ended_at, tz_offset, duration_minutes, measures: [{ name, unit, value }], note } } }`. The note only when the webhook asks for it; an `event.deleted` carries neither measures nor note. Signed per [Standard Webhooks](https://www.standardwebhooks.com/): headers `webhook-id` (the same on every retry), `webhook-timestamp`, `webhook-signature` (`v1,` + base64 HMAC-SHA256 of `id.timestamp.body` with the `whsec_…` secret, shown once, stored encrypted like the calendar secrets).
- **Example**: while a webhook is set up or edited, the form shows what it would send for the chosen format, moments and note option, built by the server with the same code as a real call, with every measure of the tile filled with a made-up value.
- **Readable formats**: `discord` (`content`, no mentions), `slack` (`text`, also Mattermost), `ntfy` (text body, the tile as `title`). One line like "🏃 Course · nouvelle saisie · 30/11 18:05", then the measures and the note, in the language of the app that created the webhook.
- **Retries**: a call that doesn't answer 2xx within 10 s is tried again after 1 min, 5 min, 30 min, 2 h, 12 h and 12 h, then the webhook turns off (the app shows it; it can be turned back on). Pausing drops what was waiting. No redirects are followed.
- **Privacy**: a call's content is kept only while it waits; the history (50 attempts per webhook) keeps the date, the kind, the status and the duration. Erasing an event for good drops its waiting calls; erasing a tile erases its webhooks.
- **Local network**: allowed by default (Home Assistant next to the server). `webhooks.local_targets = false` (`LIFELOG_WEBHOOKS_LOCAL_TARGETS`) refuses addresses that resolve to a private, loopback or link-local address, checked at each call; the connection is then made to the address that was checked (no second lookup).

### 5.7 Attached files (server mode)

Files attached to events (photos, GPX/FIT traces) are two things. The **row** (`attachment`: id, event, kind, name, mime, size, SHA-256, a preview of at most 40 KB for photos) is synchronised like any other row, in `changes.attachment`; erasing it for good is a `purge` of `tbl = "attachment"`. The **content** goes through `PUT /api/v1/blobs/{sha256}`, in the attachments directory, one file per distinct content and user (`<dir>/<user>/<sha256>`), so two users never share a file and the same file attached twice is stored once.

- **Room**: 25 MB per file; per user `attachments.max_per_user` (`LIFELOG_ATTACHMENTS_MAX_PER_USER`, default `1GB`, `0` = unlimited), counted from the contents received (table `blob`). Over it, the upload gets `507`.
- **Read on demand**: a device that never held a content reads it from the server when it is opened. When the server gives no answer, the app says the file is out of reach, not lost, and offers to try again ([ADR 0079](adr/0079-a-file-that-cannot-be-reached-is-not-lost.md)).
- **Erasing for good** really erases: purging an event or a tile drops the rows of its files, and a content that no row refers to any more is deleted from disk.
- **Safe to serve**: contents are sent as `application/octet-stream` with `nosniff` and `Content-Security-Policy: sandbox`; the app shows them itself.
- The `.sqlite` and `.json` server exports do not carry attachments (the app's `.zip` export does).

## 6. Architecture

### 6.1 Client (PWA)

```
app/
  src/
    ui/            Svelte screens and components
    lib/domain/    computations: durations, streaks, goals, achievements (pure, tested functions)
    lib/db/        SQLite WASM in a Web Worker, schema, HLC, merge, export/import
    lib/sync/      HTTP client, passkeys, push/pull cycle
    lib/i18n/      FR and EN dictionaries
    lib/io/        CSV, download
  public/          icons (the manifest is generated by vite-plugin-pwa)
```

- The database runs in a **Web Worker** (OPFS requires it for synchronous access, and the UI doesn't block).
- The page never holds the entries: the worker computes the home summaries, a tile's screen (its view without entries, totals per day for the charts and the calendar, the journal a page at a time) and pushes the sync in pages, so the page's memory does not grow with the data ([ADR 0002](adr/0002-memory-bounded-sync-and-tile-screens.md)).
- A **Service Worker** caches the app for offline use.
- Persistence is requested via `navigator.storage.persist()` to avoid eviction by the browser.

### 6.2 Server

```
server/
  migrations/      PostgreSQL and SQLite SQL
  src/
    config.rs      TOML file + LIFELOG_* variables
    db.rs          merge, cursor, snapshot (same queries on both engines)
    auth/          sessions, tokens, passkeys, OIDC
    api.rs         /api/v1 and /hooks routes
    export.rs      SQLite and JSON export/import
  tests/           integration tests (SQLite, and PostgreSQL if LIFELOG_TEST_PG)
```

**Decided during implementation**: a single crate rather than three, and no `Storage` trait. sqlx's `Any` driver runs the same queries on PostgreSQL and SQLite, which makes the abstraction unnecessary for now. We'll split if a third engine or a second binary shows up.

No admin CLI: configuration is enough. `lifelog-server --check` validates the configuration and the database, then exits.

Configuration through environment variables, for example `LIFELOG_DATABASE_URL=postgres://…` or `sqlite:///data/lifelog.db`. The URL scheme picks the implementation. Structured settings (the list of OIDC providers) go in a TOML file pointed to by `LIFELOG_CONFIG`. Secrets are never written in clear: the configuration references files (`client_secret_file`), which works directly with sops-nix or agenix.

The server listens over HTTP on a local address. It is meant to sit behind a reverse proxy (Caddy, nginx) that handles TLS. It knows its public URL (`LIFELOG_PUBLIC_URL`), needed for passkeys and OIDC callbacks. It reads `X-Forwarded-For` for one purpose only, the per-address limits below, and only from a trusted proxy (`trusted_proxies`, `LIFELOG_TRUSTED_PROXIES`, NixOS `services.lifelog.trustedProxies`; default `127.0.0.1` and `::1`): the last address of the header that is not a proxy is the caller, any other sender's header is ignored.

**Limits on unknown callers** (ADR 0017): the sign-in endpoints (`/auth/*`) allow 30 calls a minute per address, and `/hooks` counts the calls that fail (unknown token) per address and answers `429` after 20 a minute; good webhook calls are only limited by their token (60 a minute). Asking for a reading of an account is limited to 60 calls a minute per user (ADR 0083). The pending sign-in and passkey tables hold 10,000 entries and drop their oldest one when full, never everyone's.

The server sets the security headers itself on every answer that does not set its own: a `Content-Security-Policy` that allows only the app's own origin (scripts with the SQLite WebAssembly module, styles, images with `data:`/`blob:` plus OpenStreetMap tiles for the optional background of the route viewer and the route map, `connect-src 'self'`, no framing, no plugins), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security` (one year) when `LIFELOG_PUBLIC_URL` is https (ADR 0016). Uploaded files keep their stricter `sandbox` policy. A reverse proxy must not replace them with weaker ones; it may add `includeSubDomains` to HSTS for the whole domain if it wants.

Distribution: a NixOS module, a Nix package and a Docker image (built by the flake, see 6.4). An example `docker-compose.yml` with PostgreSQL is in `docs/`.

### 6.3 Redis

**Decided**: **Redis is not used in v1.** For a personal or family server, PostgreSQL is plenty (including `LISTEN/NOTIFY` to notify other devices live if wanted). Redis may be used later, as an option, to:
- broadcast changes in real time between devices (pub/sub, SSE) if we outgrow a single process;
- act as a session cache;
- rate-limit requests (webhooks, sign-ins).

The code must not depend on it: behind a trait, off by default.

### 6.4 Nix

The repository ships a **`flake.nix` at the root**, from the skeleton on (step 1 of the plan). It exposes:

| Output | Contents |
|---|---|
| `devShells.default` | Rust from nixpkgs (cargo, clippy, rustfmt, rust-analyzer), Node.js 22 + pnpm, `sqlite`, `postgresql`. `nix develop` is enough to build and test everything. |
| `packages.server` | The `lifelog-server` binary (`rustPlatform.buildRustPackage`), with the PWA embedded so it serves it on the same origin (see 5.5). Rust tests run during the build. |
| `packages.app` | The built PWA (static files), via `pnpm` and a pinned dependency hash. TS tests run during the build. `packages.app-solo`: the GitHub Pages variant. |
| `packages.default` | The server. |
| `packages.docker` | OCI image built with `dockerTools`, no Dockerfile. |
| `nixosModules.default` | NixOS module `services.lifelog` for self-hosting (see below). |
| `checks` | Builds of the PWA and the server, hence their tests. Run by `nix flake check` in CI (`clippy` and `rustfmt` run in the CI's Rust job). |

NixOS module, usage example:

```nix
services.lifelog = {
  enable = true;
  listen = "127.0.0.1:8080";               # not exposed directly
  publicUrl = "https://lifelog.example.com";
  database.createLocally = true;           # creates the PostgreSQL database and role (otherwise SQLite in /var/lib/lifelog)

  registration.enable = true;
  auth.passkey.allowRegistration = false;  # passkey added from an existing account
  auth.oidc = {
    pocket-id = {
      displayName = "Pocket ID";
      issuer = "https://id.example.com";
      clientId = "lifelog";
      clientSecretFile = config.sops.secrets."lifelog/pocket-id".path;
      allowRegistration = true;            # only accounts from your own IdP can register
    };
    google = {
      displayName = "Google";
      issuer = "https://accounts.google.com";
      clientId = "1234.apps.googleusercontent.com";
      clientSecretFile = config.sops.secrets."lifelog/google".path;
      allowRegistration = false;           # sign in to an existing account only
    };
  };
};

# The host's reverse proxy
services.caddy.virtualHosts."lifelog.example.com".extraConfig = ''
  reverse_proxy 127.0.0.1:8080
'';
```

Every server option is exposed by the module, which generates the environment variables and the TOML file. Secrets go through sops-nix (or agenix) via the `*File` options. The module creates a hardened systemd service (`DynamicUser`, `ProtectSystem=strict`, `StateDirectory`, system call filter, `ProtectProc=invisible`, `ProcSubset=pid`, `ProtectKernelLogs`, `RestrictSUIDSGID`, `RemoveIPC`, a private user namespace unless the database is created locally, and, with `webhooks.localTargets = false`, `IPAddressDeny` of the private ranges with `ipAddressAllow` for the addresses it must still reach; ADR 0020), loads the OIDC secrets with `LoadCredential`, and with `createLocally` sets up the database in `services.postgresql` (Unix socket authentication, no password). The reverse proxy and TLS stay in the host's configuration. Other options: `timezone` (time zone for webhooks without an offset, defaults to `time.timeZone`), `extraSettings`, `environmentFile`.

**Decided during implementation**: nixpkgs only (no `crane` nor `rust-overlay`). The flake has a single input, nixpkgs' Rust is enough, and `Cargo.lock` is used directly for the build.

## 7. Technical choices

| Topic | Choice | Why | Alternatives ruled out |
|---|---|---|---|
| Client storage | **Official SQLite WASM** (`@sqlite.org/sqlite-wasm`) persisted in **OPFS** | The export is the file itself, no conversion. SQL queries for stats. Same engine as the SQLite backend. | IndexedDB (Dexie): would need converting to SQLite on export, and no SQL for stats. |
| Client language | **TypeScript** | Mature PWA ecosystem, typing. | Rust/WASM (Leptos): tempting to share code with the server, but heavier to build and debug, and the UI is still DOM. |
| UI framework | **Svelte 5 + Vite** | Light bundle (good for offline and modest phones), simple reactivity for a counter ticking every second. | React (heavier), Solid (smaller ecosystem). Reversible choice at this stage. |
| Solo mode hosting | **GitHub Pages**, deployed by GitHub Actions | Free, static, no server to maintain. | Netlify, Cloudflare Pages (equivalent, but one more account). |
| i18n | **Home-made TypeScript dictionaries** | Two languages, a few hundred keys: one typed object per language is enough. French is the source, a key missing in English is a compile error. Date and number formats through `Intl`. | Paraglide (one more tool for no gain at this size), svelte-i18n (loaded at runtime). |
| PWA | **vite-plugin-pwa** (Workbox) | Generated manifest and Service Worker, standard caching strategy. | Hand-written Service Worker. |
| Identifiers | **UUIDv7** | Unique without a server, sortable by time. | Auto-increment integers (collisions between devices). |
| Write ordering | **HLC** | Robust to phones with skewed clocks. | Wall-clock `updated_at` (fragile). |
| Server | **Rust, axum, tokio** | Requested. axum is the de facto standard, lightweight. | actix-web (equivalent, less idiomatic with tokio). |
| Server DB access | **sqlx** (`Any` driver, `postgres` and `sqlite` features) | One tool and the same queries for both engines, built-in migrations. | Diesel (heavier), SeaORM (an ORM is overkill for 2 tables). |
| Server auth | **Passkeys (`webauthn-rs`) + generic OIDC (`openidconnect`)** | No password to store or reset. Generic OIDC: any provider without specific code. | Username/password (rejected), hard-coded Google/Facebook integrations. |
| Build and deployment | **Nix flake** (devShell, packages, OCI image, NixOS module) | Reproducible dev environment, and declarative deployment on a NixOS NUC. Docker stays available for everyone else. | Dockerfile only, install scripts. |
| Exchange format | **SQLite + JSON** | SQLite = full, queryable backup. JSON = readable and scriptable. | CSV (loses the structure). |

### Browser support

OPFS with synchronous access is available in Chrome/Edge 108+, Firefox 111+ and Safari 16.4+ (iOS included). Older browsers are not supported. Possible fallback later: in-memory SQLite + backup in IndexedDB.

**iOS caveat**: Safari may purge a non-installed site's data after 7 days without a visit. The interface should encourage "Add to Home Screen" and remind users to export or sync.

## 8. Future integrations

Not in v1. Two families, depending on whether they need a server.

### 8.1 File import

Except for Apple Health and the Strava archive, which go through the server, the PWA reads these files locally, with no third-party account and offline. Drop a file, or share it to the PWA (Share Target on Android).

- **GPX, FIT, TCX** (watches and sports apps): each file becomes an event with date, distance, duration and elevation gain, with the file attached so the route can be viewed: previewed at the top of its entry, shown as a miniature in the journal and across the top of the reading page, and full screen, where a tap on the route (or a slide on a profile) shows that point, the panel folds away to give the map the whole screen, coloured by speed (blue slow, red fast), with drag, pinch, wheel and button zoom, and elevation and speed profiles that show the matching point on the route. An OpenStreetMap background can be turned on in the viewer; it is off by default and until then nothing leaves the device ([ADR 0060](adr/0060-trace-viewer-full-screen.md)). Several files at once, into an existing tile or a new one; gzip-compressed files (Strava's `.fit.gz`) are inflated first. The event id is derived from the tile and the file's SHA-256, so importing a file again adds nothing (`event.source` = `{ trace, uid, h }`); an event that came with a merged tile is recognised by its file and left as it is ([ADR 0066](adr/0066-app-imports-follow-the-common-rules.md)).
- **Lichess** (games and puzzles). With a server, the Lichess account is a generic connector account (`connector_account`, with its settings: username, language, optional server URL; the optional token is sealed with the server key like the forge tokens and never returned). Each ticked stream (games, puzzles) is a `connector_link` to a tile, with its own « read up to » cursor, and the server reads them every 30 minutes (an account whose reading fails is read every 2nd, 4th, then 8th round at most until one works, or at once when asked to sync; all live connectors share this loop, `server/src/connector.rs`). Without a server, the app reads it from the browser instead, so it works in standalone mode too (the Lichess API answers cross-origin requests). Games come from `GET /api/games/user/{name}` (public, no token needed), puzzles from `GET /api/puzzle/activity` with a personal token limited to `puzzle:read`. In the browser, the username, the token and the « read up to » moments are kept in local storage only: never synced, never exported. One tile per kind (created on the first reading; once merged into another tile, the reading goes on there, [ADR 0067](adr/0067-lichess-account-follows-a-merged-tile.md)), one event per game or per puzzle attempt, with a `Win` / `Success` measure (100 / 50 for a draw / 0) that a tile can average over the month (`display = measure:<field>:avg:<period>`) and the statistics average over the chosen range. The event id is derived from the game id, or the puzzle id and the time played (`lifelog-lichess`, tile, kind, uid; `event.source` = `{ lichess, uid, user }`), so reading again adds nothing (the server and the browser use the same recipe, so they never double up); an event that came with a merged tile is recognised by its source ([ADR 0063](adr/0063-events-of-a-merged-tile-are-recognised.md), [ADR 0066](adr/0066-app-imports-follow-the-common-rules.md)); events in the trash or erased for good are not brought back.
- **Steam** (achievements and time played), the first connector that is described by its manifest alone. Accounts and links are generic (`server/src/accounts.rs`, tables `connector_account` and `connector_link`, migration 0023): `POST /api/v1/connectors/steam/accounts` takes the fields of the manifest's `form` (`steamid`, `key`), checks them against it (types, required, secrets apart), asks Steam who it is (a profile name is turned into the SteamID64) and keeps the key sealed with the server key, never returned (the account only says which secrets are `stored`); `GET` lists the accounts with their links, `DELETE .../accounts/{id}` removes one and its links, `POST .../accounts/{id}/sync` reads it now. A link ties an account to a tile (`POST /api/v1/connectors/steam/links` `{ account_id, tile_id, settings }`, `PATCH .../links/{id}/settings`, `DELETE`; asking again for the same account, tile and settings answers `200` with the existing link instead of making a second one), with the manifest's `settings`: `what` (`achievements` or `playtime`) and `title_filter` (only the games whose name contains it). The server reads every account every hour (interval from the manifest) with the official Web API (`GetOwnedGames`, `GetPlayerAchievements`), so the profile and its game details must be public (else the account says `steam.private`). A 401/403 or a 5xx answer is tried once more after 2 s (Steam answers them under load too); only a refusal whose text blames the key ("Access is denied… verify your key") is `steam.bad_key`, any other refusal is the passing `steam.denied` (it carries the HTTP code and a short excerpt of Steam's answer, and the message asks to check that the profile and its game details are public; the account is read again on the next rounds, never blocked), any other failed answer is `steam.http` and the message names its HTTP code (`Steam a répondu par une erreur (503)`), a game for which Steam keeps answering 5xx is left for the next round without flagging the account (unless at least 3 games of the pass all fail that way, then `steam.http` names the status: fewer prove nothing, a single game that always answers 500 must not flag the account, ADR 0048), and one game that Steam denies does not stop the others (three denials in a row end the pass). A 403 saying "Profile is not public" is not retried: for `GetPlayerAchievements` it means the stats of that one game are private (even with a public profile and public game details), so the game is left aside until it is played again without any error, and only a pass where every game answers so is said as `steam.private`; for `GetOwnedGames` it is `steam.private` right away (ADR 0032). Achievements: one event per unlocked achievement at its unlock time, noted "Game — Achievement" (a game is asked again only after it was played; 150 games at most per reading). Time played: Steam only gives the total per game, so each reading adds one event per game played since the previous reading, dated at the reading (hourly, so the minutes land on the right day, even for a session that crosses midnight; after a pause of more than 3 hours, at the game's last launch when it falls in the gap), with the difference in the first measure of the tile that counts time, in its unit (else the first one without a known unit), named "Time played". The first reading only records the totals as a starting point (Steam has no per-day history, so nothing is invented); the daily time played is then the sum of the day's events. The tiles made from the Steam streams are filed under the `Steam` tag (the stream's `group`; the tag chip shows the Steam icon, and tiles that already held Steam entries get the tag once at startup). Event ids: `lifelog-steam`, tile, kind, uid (`<appid>:<apiname>` or `<appid>:<last played>:<total>`); `event.source` = `{ steam, uid, game }`; reading again adds nothing, and events in the trash or erased for good are not brought back. `[connectors.steam] api` in the config changes the API address (tests, mirrors). The diagnostic panel of the account lists the games that failed (`in_error`, with the status) and the games set aside for private stats (`set_aside`), see below.
- **Garmin** (activities and their traces, nights, steps, weight, resting heart rate; server only, [ADR 0056](adr/0056-garmin-personal-api-connector.md), [ADR 0087](adr/0087-garmin-health-data.md)), described by its manifest like Steam. The account is a [personal key](https://developer.garmin.com/gc-developer-program/personal/personal-api/) made by its owner in Garmin Connect (30 days to one year), sealed with the server key and exchanged for an access token at each reading. A link's `settings`: `what`, the kind of activity (`running`, `cycling`, `walking`, `hiking`, `swimming`, `fitness_equipment`, `winter_sports`, `water_sports`, or `other` for all the rest; Garmin's own list of types says which kind a type is under), and `traces` (attach the recorded file, on by default). Every hour the server lists the activities (all of them the first time, then the last 14 days, since a watch may sync late): one event per activity, noted with its name, with its local time offset, and an end when the tile keeps periods. Distance, duration, elevation gain, calories and average heart rate go to the tile's fields by unit, whatever way it is written (km or miles, min, h or s, m, kcal or kJ, beats per minute; metres are the distance of a swim, and a lone field in metres of another kind stays empty, since it could be the distance or the climb). The recorded files are then fetched, newest first, 200 at most per reading, and attached when they hold a route; the rest wait in the link's `state` (`{ done, since, traces: [[activity, tries]] }`), a file that fails is dropped after 5 readings, and a file the person removed does not come back unless the link's settings change. A reading stops fetching files as soon as the account's links change, so a newly ticked kind is read at once. Event ids: `lifelog-garmin`, tile, activity id; `event.source` = `{ garmin: <type>, uid }`. An event that came with a merged tile keeps its id and is recognised by its `uid` (but one erased for good after the merge can come back while it is among the last 14 days, [ADR 0063](adr/0063-events-of-a-merged-tile-are-recognised.md)). Events in the trash or erased for good are not brought back, and an activity edited in Garmin Connect after it was read is not updated. "Read the history again", on the link, lists everything once more (link `state`: `reset`) and gives the events already there the measures and the end they lack (health streams too); the values, notes and names that are there stay, no file is fetched again, and nothing deleted comes back ([ADR 0098](adr/0098-reading-a-history-again-completes-the-events.md)). An outing already in the tile from Strava, a file or Apple Health is linked as the same fact, with Garmin as the main event. Four more values of `what` are health streams, read by range of days instead of from the list of activities: `sleep` (one event per night, a period, with the time asleep), `steps` and `resting_heart_rate` (one event per finished day, at noon in the server's time zone) and `weight` (one event per weighing); the figure goes to the tile's first field in a unit of its own (a length of time; steps or no unit; beats per minute; kilograms or pounds). The first reading goes back in time until two years in a row hold nothing, and continues at the next reading if it is cut short (link `state`: `{ since, back, empty }`); after that the last 14 days are read again, and an event whose figures Garmin changed is updated, its note and other measures staying (`event.source` = `{ garmin: <what>, uid: "<what>:<date>", h }`, `h` fingerprints the figures; the moment instead of the date for a weighing). `[connectors.garmin] api` changes the API address (tests, or `https://personal.connectapi.garmin.cn` for an account in China).
- **Apple Health** (`export.zip` from the Health app, or its `export.xml`; server only, [ADR 0070](adr/0070-apple-health-is-read-by-the-server-only.md)): the file is sent to the server (`/api/v1/import/health`), which reads it as a stream (the XML can weigh gigabytes), in two passes; without a server, the app says that one is needed. The first pass only counts what the file holds (types, period, sources). The person then picks the types to import and, for each, the tile it feeds (an existing one, or a new one created at import) and which measure takes which value; the server then writes the events while the screen shows how far it got. If a tile it fills is merged or deleted meanwhile, the import stops and says to import the file again, as for Strava ([ADR 0078](adr/0078-a-file-import-stops-when-its-tile-goes.md)). Nothing is converted except units (lb to kg, mi to km, °F to °C, kJ to kcal…): a value is stored as Apple wrote it, a rating scale is not remapped. Workouts become events (distance, duration, energy), sleep phases become one period per night (the Watch wins over the phone for the same night), systolic and diastolic samples taken together become one event with two measures, and types that flood the file (steps, heart rate) can be grouped per day (total, or average). The event id is derived from the sample (`lifelog-health`, tile, type, time, source), so importing a newer export adds only what is new, and a sample the file reads differently corrects its event (`event.source` = `{ health, uid, h }`, `h` fingerprints the values). Events in the trash or erased for good are not brought back, unless the person ticks "also bring back the samples I had erased for good", which lifts their erasure. The choices are remembered in `meta.health.rules` for the next import. GPS routes (`workout-routes/*.gpx`) are left for the GPX import above.
- **CSV** (history from another app, spreadsheet export): the user says which column is the date, which tile to feed, and which column goes into which measure. The mapping is remembered for later imports.

### 8.2 Strava and Komoot

Checked on 2026-12-22 ([ADR 0056](adr/0056-garmin-personal-api-connector.md)):

- **Strava** is read from its export zip only. Its OAuth 2 API needs a paid subscription since June 2026, and its [policy](https://www.strava.com/legal/api_policy) forbids keeping the data longer than 7 days, which contradicts the purpose of LifeLog.
- **Komoot** has no public API: its tours come in as GPX files (8.1).

Other services (Google Fit / Health Connect) would follow the server-side connector model. Health Connect, like Apple Health, is only reachable from a native app, not from a PWA: Apple Health goes through its file export (8.1).

### 8.3 Calendars (file without a server, link or CalDAV with a server)

A calendar feeds a tile: each calendar event becomes a LifeLog event, planned until its date has passed. Note: "Title · Location". For a period tile, the calendar event's end becomes `ended_at`.

- **Stable identifier**: the LifeLog event's id is derived from the tile and the calendar's `UID` (and `RECURRENCE-ID`) (truncated SHA-256, UUID version 8), with the same recipe in the app and the server. Re-reading the calendar, reimporting the file or switching from the file to the link never creates duplicates. A linked calendar and a file also find the events that came with a merged tile, which keep the id that tile gave them ([ADR 0064](adr/0064-calendars-and-strava-after-a-merge.md), [ADR 0066](adr/0066-app-imports-follow-the-common-rules.md)).
- **What the calendar owns**: the date, the end and the note, as long as nobody changed it in LifeLog (`event.source.note` keeps the calendar's note to tell). Measures and a note written in LifeLog stay. A calendar event's date can't be edited in the app.
- **Changes**: a moved event is updated. A cancelled future event (`STATUS:CANCELLED`) or one removed from the calendar goes to the trash; a past event stays (it happened). An event moved to the trash in LifeLog stays there, and one erased for good stays out. A file never removes anything (it may only hold part of the calendar).
- **Limits**: a recurring event (`RRULE`) counts as its first occurrence, plus any occurrences listed separately. An "all-day" event starts at midnight (in the calendar's time zone, otherwise `LIFELOG_TIMEZONE`).

**Why the server.** A browser can't read an iCloud calendar (no CORS headers), and it has to be re-read even when the app is closed. The server re-reads each linked calendar every 30 minutes (a calendar whose reading fails is read every 2nd, 4th, then 8th round at most until one works, or at once when asked to sync) and writes through the usual merge: events reach devices on the next sync.

**Secrets.** The link (which grants access to the calendar) and the CalDAV password are encrypted (XChaCha20-Poly1305) with a key kept outside the database (`LIFELOG_SECRET_KEY_FILE`, created on first start; by default next to a SQLite database). The app only sees a hint ("p52-caldav.icloud.com/…"). Network errors never contain the URL. The server only reads public `https://` (or `webcal://`) addresses: no `http`, no local address, so that a link can't be used to probe the server's network. An administrator whose calendar or forge server is on a private network lists it in `allow_private_hosts` (`LIFELOG_ALLOW_PRIVATE_HOSTS`, NixOS `services.lifelog.allowPrivateHosts`): host names, `*.` sub-domains, addresses or networks (ADR 0023); redirects and the addresses a CalDAV server announces are still checked (ADR 0057) and a refusal says "private address refused". Erasing a tile for good erases its links (table `connector_link`, never synced nor exported).

**Calendar accounts.** A calendar account is a generic connector account (`/api/v1/connectors/calendar/accounts`, form of `connectors/calendar/manifest.json`): either a published link (the address is the secret; the account is named after the calendar) or a CalDAV login (iCloud, Nextcloud…; the server lists its calendars to check it and names it « me · host »). Each calendar of the account is a stream, ticked into a tile in the settings or picked when linking from the tile: its link (`/api/v1/connectors/calendar/links`) has the settings `calendar` (which one, for a CalDAV account), `name`, `include_past` and `title_filter`. The same address or login again is a new account. Removing the account unlinks its calendars; the app then asks whether their events stay or go to the trash.

**iCloud.** Link: Calendar app › Calendars › ⓘ › Public Calendar › Share Link (only the creator of a shared calendar can make it public). CalDAV: server `https://caldav.icloud.com/`, Apple ID and app-specific password; also works for a calendar shared with you. Apple doesn't allow limiting that password to one calendar: it opens the whole iCloud account to the server.

**Origin of an event.** Every event brought from outside says where it comes from in `event.source`: a commit carries its forge account (`forge` id, `kind`, `host`, `login`, so the label survives the account), a calendar event its account, its link and the calendar's name (`calendar`, `feed`, `cal`). Unlinking a tile, removing a forge or CalDAV account, or unlinking a calendar keeps the events by default; `DELETE …?entries=trash` also moves to the trash (recoverable, no webhook) the events that came from it, and the app asks. In a tile with several origins (by hand, GitHub, GitLab, a calendar…), the journal and the statistics tab (charts, figures, goal and calendar) show the same chips, one per origin, to switch it on or off (one choice for both tabs; the journal leaves the entries out before its page limit). Each source can be given a name and an icon (rows of `source_look`): the app looks them up by the event's origin key (`forge:<account>`, `cal:<link>`) to label the journal badge, the event's dialog and the statistics chips, and keeps them on the device. **Purge and reimport** (`POST /api/v1/connectors/forge/links/{id}/reimport`, `POST /api/v1/connectors/calendar/links/{id}/reimport`) reads the whole history again with the events put back as freshly imported (the trashed ones restored, edits lost) and erases for good, through the purge table, the source's events that the source no longer has; events typed by hand are left alone. The purge table remembers the ids of events erased for good, so a source never brings them back; each forge or calendar link (`connector_link.state.epoch`) has an `epoch` (part of the event id recipe, `\n<epoch>` appended from 1), and a reimport moves it to the next one: the events the source adds from then on get new ids, so the erased ones can come back. A commit is recognised by its hash in `source.sha` (a mirror counts once, whatever the epoch), a calendar event by its ids at every epoch up to the current one. The readings count the events they skipped for that reason (`stats.erased`, shown on the source card; for a forge only a reading of the whole history can count them).

## 9. Delivery plan

1. **Skeleton**: monorepo, `flake.nix` (devShell and checks), FR/EN i18n, GitHub Pages deployment, installable Vite + Svelte PWA, SQLite WASM in a worker, migrations.
2. **Offline core**: tiles, events, dashboard, durations, goals.
3. **Stats and achievements**: streaks, records, milestones, heatmap.
4. **SQLite and JSON export / import**, with merge tests (idempotence, commutativity).
5. **Rust server**: multi-user, sync API, PostgreSQL and SQLite backends, passkeys and multi-provider OIDC, API tokens and webhooks, Nix package, NixOS module and Docker image.
6. **Sync in the PWA**: setup screen, push/pull cycle, status indicator.

Steps 1 to 4 give a complete app usable without a server. **All six steps are delivered (v1).**

## 10. Decisions and open questions

Decided (review of 2026-11-25):

- One server hosts **several users**, with no admin role. Everything is set in the configuration.
- Solo mode = PWA on GitHub Pages. Each front end only talks to its own backend, no CORS.
- Sign-in with passkeys and multi-provider OIDC, never a password.
- Achievements computed, not stored. Last-writer-wins merge per row.
- No Redis in v1, considered later for a session cache.
- Svelte, and no support for browsers without OPFS (no objection).
- French and English interface from v1.
- Goals (max or min per period) from v1, on good and bad tiles alike.
- Integrations: data sources only, nothing towards social networks.
- API tokens and incoming webhooks to push events.
- **Several measures per tile** (running: distance + duration, blood pressure: systolic + diastolic), stored as JSON in the event, UCUM units.
- **CSV**: simple export in v1, import with column mapping later (section 8.1).
- MIT license.

Data standards:

- **Mapping to health standards.** There is no standard for "life events" in general. The closest ones cover health: **HL7 FHIR** (`Observation` resource, **LOINC** codes, very complete but heavy), **Open mHealth** (simple JSON schemas, e.g. `blood-pressure`), and the Apple Health or Google Health Connect types (proprietary, but de facto standards). **Decided**: keep our format, use UCUM units from v1, and later allow mapping a field to a LOINC code (e.g. systolic = `8480-6`) to export to FHIR or Open mHealth if needed.

## 11. Implementation differences (v1)

What the code does differently from the initial spec, and why. The sections above are already up to date.

| Topic | Initial spec | v1 | Reason |
|---|---|---|---|
| PostgreSQL types | `UUID`, `TIMESTAMPTZ`, `TEXT[]` | `TEXT` everywhere, one scope per token | Same queries on both engines, no conversion (4.4). |
| Rust crates | three crates, `Storage` trait | one crate | sqlx's `Any` driver makes the trait unnecessary (6.2). |
| Session cookie | `SameSite=Strict` | `SameSite=Lax` | Otherwise the OIDC callback arrives without the cookie (5.5). |
| i18n | Paraglide | typed dictionaries | Simpler at this size (7). |
| Nix | `crane` + `rust-overlay` | nixpkgs only | A single flake input (6.4). |
| Client sync state | `sync_state` table | `sync_state` key in the `meta` table, excluded from export | One table fewer, same effect. |
| pnpm | not specified | pnpm 11, only versions published more than a day ago (`minimumReleaseAge`) | Protection against npm packages compromised right after publication. |

Left for after v1: section 3.2 and section 8 (GPX/FIT/CSV imports, Strava), Redis session cache, LOINC codes.

## Forges (GitHub, GitLab, Forgejo/Gitea)

A forge account is a generic connector account (`/api/v1/connectors/forge/accounts`): the form of `connectors/forge/manifest.json` asks for the forge, the instance address and a read-only token (sealed with the server key, never returned); the server checks it, keeps the login and the addresses the forge knows (`settings.login`, `settings.emails`) and names the account « GitHub · alex ». Its one stream, the commits, is ticked into a tile: the link (`/api/v1/connectors/forge/links`) has two settings, `emails` (the author addresses that count, the account's when empty; when empty, a commit the forge attributes to the account's login also counts, GitHub and Forgejo only) and `since` (where the history starts: a day or an RFC 3339 moment, all of it when empty). For GitHub, each reading also asks the commit search (`/search/commits`, `author:<login>`, by `author-date` period) for the commits made to public repositories the account is not a member of; they are added with the others (a commit seen both ways counts once, by hash; a failed search never fails the reading). The search reads the whole history, newest first, in steps: a reading makes at most 120 calls (at 30 a minute, about 4 minutes) and the link keeps `search_back`, the date down to which it has read, so the next reading carries on from there until it is `null`; the periods since the last reading are searched each time. A link read before the search existed has no `search_back` and so reads its whole history in the same way. The link's *history start* date limits how far back it goes. The server reads every link of an account together every 30 minutes, on the default branch of each repository, and writes one event per commit (id from the tile and the commit hash, so a mirror counts once and a reading never doubles up). Each link keeps in `state`: `resume_at` (the next reading looks back two days from the start of the last good one), `epoch`, `reset` and `erased` (see *Origin of an event*). Changing a link's settings starts its reading over from `since`. A tile follows either forges or calendars, not both (the manifests' `excludes`). The stats of a reading (`links`, `repos`, `mine`, `added`, `erased`) also say `total` (commits on the tile, this reading included); `mine` is only what this reading saw, which after the first one is the period since the previous reading (two days of overlap). A commit counts for a link without typed addresses when its address is one the forge lists for the account, when the forge attributes it to the account's login (GitHub, Forgejo), or when its author name is the account's profile name (`name`, kept in the account settings, read from the profile when an older account lacks it): GitLab names no account, and the user's other identities use other addresses but the same name. With addresses typed, only they count. A link keeps the number of this rule (`rule`): one read under an older rule reads its whole history again once (without calling the webhooks), since the two days of overlap would never bring the commits the new rule adds

- **Connector diagnostics** (ADR 0037): every reading of a connector account is noted in `connector_reading` (migration 0030: time, duration, ok, entries added, coded error, reported lists; 30 readings and 30 days kept per account, purged with the account), and `GET /api/v1/connectors/{id}/accounts/{account}/diagnostics` returns them newest first. The forge's diagnostic panel lists the authors seen in the repositories read but not counted (name, address, number of commits: the way to find an identity the rule does not know), the repositories read (the user's commits / commits seen) and, for GitHub, how far back the search has read. The calendars list each calendar read (past · upcoming · +added ~updated -removed) and the ones that failed; Lichess lists each link read (games or puzzles, seen · +added) and the ones that failed. A reader reports lists with `accounts::report(key, items)`; the manifest's `diagnostics` names and titles them. The app shows them in a panel opened from the account row (Details and History tabs, copy the report). On the row (ADR 0040) the three buttons 🩺 🎨 ⚙️ stay on one line to the right of the name and a button stays pressed while its panel is open; a live account's row says nothing of its last reading or figures (they are at the top of the panel), only what failed, in red.
