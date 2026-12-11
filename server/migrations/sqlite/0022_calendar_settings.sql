-- What a linked calendar brings is a set of settings declared by the connector manifest
-- (`settings` in connectors/manifests/calendar.json), kept as JSON: a new one needs no migration.
ALTER TABLE calendar_feed ADD COLUMN settings TEXT;
UPDATE calendar_feed SET settings = json_object(
  'include_past', json(CASE WHEN include_past <> 0 THEN 'true' ELSE 'false' END),
  'title_filter', NULLIF(TRIM(title_filter), '')
);
ALTER TABLE calendar_feed DROP COLUMN include_past;
ALTER TABLE calendar_feed DROP COLUMN title_filter;
