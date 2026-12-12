-- A tile erased for good used to leave its connector links behind: the source then pointed at nothing.
DELETE FROM connector_link WHERE tile_id NOT IN (SELECT id FROM tile WHERE tile.user_id = connector_link.user_id)
