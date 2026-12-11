-- What a linked calendar brings is a set of settings declared by the connector manifest
-- (`settings` in connectors/manifests/calendar.json), kept as JSON: a new one needs no migration.
ALTER TABLE calendar_feed ADD COLUMN settings TEXT;
UPDATE calendar_feed SET settings = json_build_object(
  'include_past', include_past <> 0,
  'title_filter', NULLIF(TRIM(title_filter), '')
)::text;
ALTER TABLE calendar_feed DROP COLUMN include_past, DROP COLUMN title_filter;
