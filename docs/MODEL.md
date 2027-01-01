# Data model

**Keep this page up to date**: any change to a table, a column, a link between objects or a word of the vocabulary changes this page in the same PR. The SQL view at the end and `docs/sync-columns.json` (the columns of the synced tables) are generated from the SQLite migrations (`python3 docs/model-sql.py`), and CI fails when they are stale. The app and server tests check their own column lists, their lists of synced tables, every backend's tables and the export file against `sync-columns.json` ([ADR 0003](adr/0003-one-list-of-synced-columns.md), [ADR 0044](adr/0044-one-list-of-synced-tables.md)); a server connector creating rows uses `db::server_row`, which fills every column.

## Words

The words are the same in the interface, the code, the database and the API:

- **tile**: what the user tracks (a habit, a measure, a period such as sleep). It is what the home screen draws. Table `tile`.
- **measure**: a number an event can carry (distance, duration…); declared by the tile. Table `tile_field`. Its `unit` is kept as written; what it means is in `connectors/units.json` ([ADR 0097](adr/0097-one-table-of-units.md)). A measure whose unit is `★` is a **star rating**: a whole number from 0 to 5, never required (no table change).
- **event**: one occurrence of a tile, at a time, with optional measures, an optional end (a period) and a note. Table `event`.
- **account**: what a source needs to be read (a login, a token, a server address): a Steam or Garmin key, a forge token, a CalDAV login or a published calendar address, a Lichess username.
- **stream**: one kind of data an account (or the user) can feed a tile with: the achievements or the playtime of a Steam account, the commits of a forge, the events of one calendar, the games or the puzzles of Lichess, the runs, the rides or the nights of Garmin. The kinds are declared in the connector's manifest (`streams`).
- **link**: a ticked stream, stored: it says "this stream of this account feeds this tile" (account + stream + tile + the settings it fixes). Ticking a stream creates the tile and its link; linking a source from a tile creates the link. Unlinking stops the feed and keeps the events.
- **source**: where an event comes from, written in `event.source` (by hand, a calendar, a forge, a connector, a file import).

## How they relate

A **stream produces events**, and it carries the **measures** those events fill in (km, duration, energy…). A **tile is linked to streams** and shows what they produce. One stream is special: the **manual stream**, the one every tile has. It needs no account, it is configured on the tile itself (its measures are the tile's own) and its events are the ones typed by hand (the +1 button, the event dialog). Every other stream needs an account and a link.

When several streams saw the same fact (the same run from two sources), the tile keeps the list of those identical events (`event.same_as`) and shows them as one composite fact.

```mermaid
flowchart LR
    ACC["account<br/>Steam, forge, CalDAV, Lichess…"] -- "offers" --> STR["stream<br/>(declared in the manifest)"]
    STR -- "produces" --> EV["events"]
    STR -- "carries" --> M["measures"]
    MAN["manual stream<br/>(configured on the tile)"] -- "produces" --> EV
    MAN -- "carries" --> M
    STR -- "a link ties it to" --> TILE["tile"]
    MAN -- "always tied to" --> TILE
    TILE -- "lists the events of its streams" --> EV
    EV -- "same_as: identical events across streams" --> EV
    EV -- "has files" --> ATT["attachments"]
```

Where this is stored today: the measures are declared on the tile (`tile_field`) and each event says which stream produced it in `event.source`; the link rows are server-side. Steam, Garmin, Lichess, the forges and the calendars (a published link or a CalDAV account, whose calendars are asked of the server) all use the generic `connector_account` + `connector_link`; Strava and Apple Health are file imports and use neither. Each reading of an account is noted in `connector_reading` (when, duration, ok, entries added, coded error, the lists its connector reported; the last 30 per account and none older than 30 days, deleted with the account; not synced, not exported).

## Synced data

These tables travel through the sync (last writer wins per row, by hybrid clock `updated_at`), live in the app's local database and on the server, and make up the export file. A deleted row stays with its `deleted_at` (the trash) until it is erased for good, which removes it and writes a `purge` row so that no device or source brings it back. The erasure can be lifted: importing a file that brings erased tiles offers to restore the ones the person chooses, which sets `purge.lifted` to 1 with a newer `updated_at` (the row is replaced, never added to, and the lift reaches every device and the server). Erasing again sets it back to 0.

```mermaid
erDiagram
    tile ||--o{ tile_field : "declares measures"
    tile ||--o{ event : "has"
    event ||--o{ attachment : "has files"
    event |o--o{ event : "same_as (same fact seen by another source)"
    event }o--o| source_look : "source key: name and icon"
    tile }o..o| tag_order : "a tag name (tile.tags) has a place"
    purge }o..o{ event : "ids erased for good"

    tile {
        text id PK
        text name
        text polarity "good, bad, neutral"
        text display_mode "frequency, abstinence"
        text size "tile size on the home screen"
        text display "what the tile shows big"
        integer span "period tile"
        text tags "JSON array"
        text deleted_at
    }
    tile_field {
        text id PK
        text tile_id FK
        text name
        text unit
    }
    event {
        text id PK
        text tile_id FK
        text occurred_at
        text ended_at "period end"
        text measures "JSON: measure id to number"
        text note
        text source "JSON: where it comes from"
        text same_as "primary event of the same fact"
        text deleted_at
    }
    attachment {
        text id PK
        text event_id FK
        text kind "trace, photo, file"
        text sha256
    }
    source_look {
        text id PK "source key"
        text name
        text icon
    }
    tag_order {
        text id PK "tag name, lowercase"
        text name "the name as written, for a tag no tile carries"
        integer position "place of the tag's chip on the home screen"
        integer deleted "1: the tag was deleted (rows are never erased)"
    }
    purge {
        text id PK
        text tbl "tile, tile_field, event, attachment"
        text updated_at
        text device_id
        integer lifted "1: erasure lifted, 0: erased"
    }
```

`event.same_as` points to the primary event of the same fact (two sources saw the same run). Linked events are shown as one: the primary event's measures win and the others fill the gaps, and the journal shows the icon of every source ([ADR 0059](adr/0059-linked-events-show-all-sources.md)); the linked event comes back if the primary is deleted. Links are flat (a primary never points elsewhere). The rule that links them automatically is the connector's `dedupe` in its manifest.

## Server only: accounts, links and webhooks

Never synced, never exported. Every table also carries `user_id`. The SQL view below lists every column.

```mermaid
erDiagram
    app_user ||--o{ identity : "signs in with (passkey, OIDC)"
    app_user ||--o{ session : has
    app_user ||--o{ api_token : "scoped to one tile or all"
    app_user ||--o{ source_schedule : "read frequency per kind"

    connector_account ||--o{ connector_link : "feeds (Steam, forges, calendars, Lichess…)"
    connector_link }o--|| tile : "one stream fills one tile"


    tile ||--o{ out_hook : "outgoing webhooks"
    out_hook ||--o{ out_delivery : "calls and retries"
    attachment }o--|| blob : "file content by hash"
```

- A tile follows either forges or calendars, not both (a `connector_link` of a forge or of a calendar on a tile refuses the other: `forge.tile_follows` / `calendar.tile_follows`, from the manifests' `excludes`).
- Merging tiles moves the links of the merged tiles to the kept one (`/api/v1/tiles/merge-links`) and can be undone (`unmerge-links`). A merge made without the server waits in the `meta` table and is told after the next sync that works ([ADR 0076](adr/0076-links-of-a-merge-made-offline.md)). The events keep their ids, so the next readings recognise them by their source ([ADR 0063](adr/0063-events-of-a-merged-tile-are-recognised.md)); linked calendars find them under the ids of the user's other tiles ([ADR 0064](adr/0064-calendars-and-strava-after-a-merge.md)). The app's own imports do the same ([ADR 0066](adr/0066-app-imports-follow-the-common-rules.md)), and the Lichess account of a device, which has no link, follows its merged tile through a note in the `meta` table ([ADR 0067](adr/0067-lichess-account-follows-a-merged-tile.md)).
- Deleting a tile for good erases its links (and its webhooks).

## SQL view

Every table of the server database, with its columns and the links between them (every table also has `user_id`; links to `app_user` are left out). Generated from the migrations: do not edit by hand.

<!-- sql:start -->
```mermaid
erDiagram
    api_token {
        text id PK
        text user_id
        text name
        text token_hash
        text scope
        text tile_id FK
        text created_at
        text last_used_at
    }
    app_user {
        text id PK
        text display_name
        text created_at
    }
    attachment {
        text user_id PK
        text id PK
        text event_id FK
        text kind
        text name
        text mime
        integer size
        text sha256 FK
        text thumb
        text created_at
        text updated_at
        text device_id
        integer server_seq
    }
    blob {
        text user_id PK
        text sha256 PK
        integer size
        text created_at
    }
    connector_account {
        text id PK
        text user_id
        text connector
        text name
        text settings
        text secret
        text state
        text created_at
        text last_sync_at
        text last_error
        text stats
    }
    connector_link {
        text id PK
        text user_id
        text account_id FK
        text connector
        text tile_id FK
        text settings
        text state
        text created_at
    }
    connector_reading {
        text id PK
        text user_id
        text account_id
        text at
        integer duration_ms
        integer ok
        integer added
        text error
        text details
    }
    event {
        text user_id PK
        text id PK
        text tile_id FK
        text occurred_at
        integer tz_offset
        text measures
        text note
        text created_at
        text updated_at
        text deleted_at
        text device_id
        integer server_seq
        text ended_at
        text source
        text same_as
    }
    identity {
        text id PK
        text user_id
        text kind
        text provider
        text subject
        text label
        text credential
        text created_at
        text last_used_at
    }
    out_delivery {
        text id PK
        text hook_id FK
        text msg_id
        text event_id FK
        text event_type
        text payload
        integer attempt
        text next_at
        text at
        integer status
        integer duration_ms
        text error
    }
    out_hook {
        text id PK
        text user_id
        text tile_id FK
        text name
        text url
        text format
        text events
        integer include_note
        text lang
        text secret
        integer enabled
        text created_at
        text last_attempt_at
        integer last_status
        text failing_since
    }
    purge {
        text user_id PK
        text id PK
        text tbl
        text updated_at
        text device_id
        integer server_seq
        integer lifted
    }
    seq_counter {
        integer id PK
        integer value
    }
    session {
        text token_hash PK
        text user_id
        text created_at
        text expires_at
    }
    source_look {
        text user_id PK
        text id PK
        text name
        text icon
        text updated_at
        text device_id
        integer server_seq
    }
    source_schedule {
        text user_id PK
        text kind PK
        integer every_min
    }
    tag_order {
        text user_id PK
        text id PK
        integer position
        text updated_at
        text device_id
        integer server_seq
        text name
        integer deleted
    }
    tile {
        text user_id PK
        text id PK
        text name
        text icon
        text color
        text polarity
        text display_mode
        text goal_kind
        integer goal_count
        text goal_period
        real sort_order
        text archived_at
        text created_at
        text updated_at
        text deleted_at
        text device_id
        integer server_seq
        integer achievements
        text size
        integer show_next
        integer span
        text display
        integer manual
        text grp
        integer pinned
        integer hide_log
        text tags
    }
    tile_field {
        text user_id PK
        text id PK
        text tile_id FK
        text name
        text unit
        real sort_order
        text created_at
        text updated_at
        text deleted_at
        text device_id
        integer server_seq
    }
    blob ||--o{ attachment : "sha256"
    connector_account ||--o{ connector_link : "account_id"
    event ||--o{ attachment : "event_id"
    event ||--o{ out_delivery : "event_id"
    out_hook ||--o{ out_delivery : "hook_id"
    tile ||--o{ api_token : "tile_id"
    tile ||--o{ connector_link : "tile_id"
    tile ||--o{ event : "tile_id"
    tile ||--o{ out_hook : "tile_id"
    tile ||--o{ tile_field : "tile_id"
```
<!-- sql:end -->

## Local only (the app)

`sync_state`, `meta`, and the generated columns `event.source_kind` and `event.source_also` (which connector an event comes from and which others saw it), used by the screens and rebuilt when the manifests change.

The map of every route keeps an index of the trace files ([ADR 0088](adr/0088-a-map-of-every-route.md)): `route_file` (one row per content: its number, `sha256`, distance, duration and how many steps it gave) and `route_step` (the steps the route makes on a grid, each with the number of its file). `meta` keeps the version of the code that made it (`route.version`): another version empties it. It is rebuilt from the files, never synced nor exported, and erased with the file.
