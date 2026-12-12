-- Free-text group of a tile (e.g. the import source "Apple Health"), shown as a chip on the home screen. NULL = no group.
ALTER TABLE tile ADD COLUMN grp TEXT;
