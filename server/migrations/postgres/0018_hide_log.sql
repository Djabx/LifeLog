-- Hide the +1 / start-stop button on the home tile and row: 1 = hidden, NULL = shown. The tile page keeps its button.
ALTER TABLE tile ADD COLUMN hide_log INTEGER;
