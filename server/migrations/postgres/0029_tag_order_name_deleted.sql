-- A tag can exist without any tile (created in Settings): its row carries the name as written
-- (`id` is the lowercase key) and `deleted`, since a synced row is never erased.
ALTER TABLE tag_order ADD COLUMN name TEXT;
ALTER TABLE tag_order ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
