-- Free-text group of a tracker (e.g. the import source "Apple Health"), shown as a chip on the home screen. NULL = no group.
ALTER TABLE tracker ADD COLUMN grp TEXT;
