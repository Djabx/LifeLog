-- Effacements définitifs : seul l'identifiant de la ligne effacée est gardé,
-- pour propager l'effacement aux appareils et refuser qu'une ligne effacée revienne.
CREATE TABLE IF NOT EXISTS purge (
  user_id    TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  tbl        TEXT NOT NULL CHECK (tbl IN ('tile','tile_field','event')),
  updated_at TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  server_seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS purge_seq ON purge(user_id, server_seq);

-- Anciens compteurs supprimés définitivement (lignes vidées, nommées ∅) : effacés pour de bon.
INSERT INTO purge (user_id, id, tbl, updated_at, device_id, server_seq)
  SELECT user_id, id, 'tile', updated_at, device_id, server_seq FROM tile WHERE name = '∅';
DELETE FROM event WHERE EXISTS (
  SELECT 1 FROM tile t WHERE t.user_id = event.user_id AND t.id = event.tile_id AND t.name = '∅'
);
DELETE FROM tile_field WHERE EXISTS (
  SELECT 1 FROM tile t WHERE t.user_id = tile_field.user_id AND t.id = tile_field.tile_id AND t.name = '∅'
);
DELETE FROM tile WHERE name = '∅';
