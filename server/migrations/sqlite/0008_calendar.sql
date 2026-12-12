-- Where an event comes from when a calendar brought it (JSON: feed, cal, uid, note), NULL otherwise.
ALTER TABLE event ADD COLUMN source TEXT;
