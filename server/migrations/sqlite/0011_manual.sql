-- Whether entries are also typed by hand (the +1 button): NULL or 1 = yes, 0 = no.
-- A tracker fed by external data (a calendar, a forge account) usually turns it off.
ALTER TABLE tracker ADD COLUMN manual INTEGER;
