-- Trophies per tile: NULL = by type, 0 = no, 1 = yes.
ALTER TABLE tile ADD COLUMN achievements INTEGER;
