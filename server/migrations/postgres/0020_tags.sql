-- Tags of a tile (several per tile): JSON array of names, e.g. ["Sport","Health"]. NULL = read the legacy `grp` column.
ALTER TABLE tile ADD COLUMN tags TEXT;
