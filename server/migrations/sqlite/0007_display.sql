-- What the tile shows big: NULL = automatic, else since, count, span, next, avg, goal,
-- or measure:<field id>:last / measure:<field id>:sum:<day|week|month>.
ALTER TABLE tracker ADD COLUMN display TEXT;
