-- The readable layer of an export file, added on top of the tables that carry the data
-- (meta, tracker, tracker_field, event). Both the app and the server run this very file on a
-- fresh export, so the two produce the same layout. Importers read only the tables of the data
-- and ignore everything below, which is rebuilt on every export and never read back.
-- Nothing deleted is here: rows in the trash are left out of every table and view.
-- Keep every statement free of semicolons inside strings and comments: the server splits on them.

-- One row per tag of a tracker, in the order the tracker lists them.
CREATE TABLE tracker_tag (
  tracker_id TEXT NOT NULL REFERENCES tracker(id),
  tag        TEXT NOT NULL,
  position   INTEGER NOT NULL,
  PRIMARY KEY (tracker_id, tag)
);

-- One row per value of an entry (a distance, a duration…), with the field it belongs to.
-- A numeric value is in `value`, anything else in `text`.
CREATE TABLE event_measure (
  event_id   TEXT NOT NULL REFERENCES event(id),
  tracker_id TEXT NOT NULL REFERENCES tracker(id),
  field_id   TEXT NOT NULL REFERENCES tracker_field(id),
  field      TEXT NOT NULL,
  unit       TEXT,
  value      REAL,
  text       TEXT,
  PRIMARY KEY (event_id, field_id)
);
CREATE INDEX event_measure_by_field ON event_measure(field_id);

-- Files attached to entries: what they are, not their content (that is in the .zip archive).
CREATE TABLE attachment (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES event(id),
  kind       TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- The name and icon given to a source of entries, by source key (health, strava, forge:<id>…).
CREATE TABLE source_look (
  id   TEXT PRIMARY KEY,
  name TEXT,
  icon TEXT
);

INSERT INTO tracker_tag (tracker_id, tag, position)
SELECT t.id, j.value, min(j.key)
FROM tracker t,
     json_each(CASE WHEN t.tags IS NOT NULL THEN t.tags
                    WHEN t.grp IS NOT NULL THEN json_array(t.grp)
                    ELSE '[]' END) j
WHERE t.deleted_at IS NULL AND j.type = 'text'
GROUP BY t.id, j.value;

INSERT INTO event_measure (event_id, tracker_id, field_id, field, unit, value, text)
SELECT e.id, e.tracker_id, f.id, f.name, f.unit,
       CASE WHEN j.type IN ('integer', 'real') THEN j.value END,
       CASE WHEN j.type = 'text' THEN j.value END
FROM event e
JOIN tracker t ON t.id = e.tracker_id AND t.deleted_at IS NULL
JOIN json_each(CASE WHEN json_valid(e.measures) THEN e.measures ELSE '{}' END) j
JOIN tracker_field f ON f.id = j.key AND f.tracker_id = e.tracker_id AND f.deleted_at IS NULL
WHERE e.deleted_at IS NULL AND j.type IN ('integer', 'real', 'text');

-- One row per live entry, ready to read: the tracker's name, the local time, the duration of a period.
CREATE VIEW v_event AS
SELECT e.id,
       e.tracker_id,
       t.name AS tracker,
       t.polarity,
       e.occurred_at,
       strftime('%Y-%m-%dT%H:%M:%S', e.occurred_at, printf('%+d minutes', e.tz_offset)) AS local_time,
       e.tz_offset,
       e.ended_at,
       CASE WHEN e.ended_at IS NOT NULL
            THEN CAST(round((julianday(e.ended_at) - julianday(e.occurred_at)) * 1440) AS INTEGER) END AS duration_min,
       e.note,
       e.source
FROM event e
JOIN tracker t ON t.id = e.tracker_id
WHERE e.deleted_at IS NULL AND t.deleted_at IS NULL
  -- An entry shown by another one (the same run read from two sources) is not counted twice.
  AND NOT EXISTS (SELECT 1 FROM event p WHERE p.id = e.same_as AND p.deleted_at IS NULL AND p.same_as IS NULL);
