-- Tags of a tracker (several per tracker): JSON array of names, e.g. ["Sport","Health"]. NULL = read the legacy `grp` column.
ALTER TABLE tracker ADD COLUMN tags TEXT;
