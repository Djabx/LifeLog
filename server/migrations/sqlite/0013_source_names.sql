-- A name and an icon the user gives to a source of entries, shown in the journal and the
-- statistics instead of the generic ones. NULL keeps the default.
ALTER TABLE calendar_feed ADD COLUMN icon TEXT
