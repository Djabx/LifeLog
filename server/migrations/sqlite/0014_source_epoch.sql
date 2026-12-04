-- A source forgets the entries it once brought and the user erased for good: entries it
-- adds from now on get other ids (the epoch is part of their recipe), so the erased ones
-- can come back. NULL is epoch 0.
ALTER TABLE forge_link ADD COLUMN epoch INTEGER;
ALTER TABLE calendar_feed ADD COLUMN epoch INTEGER
