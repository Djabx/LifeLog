-- A tracker erased for good used to leave its connector links behind: the source then pointed at nothing.
DELETE FROM connector_link WHERE tracker_id NOT IN (SELECT id FROM tracker WHERE tracker.user_id = connector_link.user_id)
