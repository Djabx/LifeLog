-- Pinned on the home screen: 1 = shown as a tile among the pinned ones, NULL = no.
ALTER TABLE tile ADD COLUMN pinned INTEGER;
