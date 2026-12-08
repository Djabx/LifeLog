-- Hide the +1 / start-stop button on the home tile and row: 1 = hidden, NULL = shown. The tracker page keeps its button.
ALTER TABLE tracker ADD COLUMN hide_log INTEGER;
