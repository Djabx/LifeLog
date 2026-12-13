-- An erasure for good can be lifted (the person restores what a file brings back): the purge row
-- stays, newer, with lifted = 1. A later erasure turns it back to 0.
ALTER TABLE purge ADD COLUMN lifted INTEGER NOT NULL DEFAULT 0
