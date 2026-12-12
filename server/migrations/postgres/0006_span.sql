-- Period tile, with a start and an end (sleep, fasting): NULL or 0 = no, 1 = yes.
ALTER TABLE tile ADD COLUMN span INTEGER;
-- End of a period (UTC instant), for a period tile. NULL: an instant, or a period still running.
ALTER TABLE event ADD COLUMN ended_at TEXT;
