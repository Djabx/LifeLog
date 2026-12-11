-- An entry that is the same fact as another one (a run read from two sources): it points to the
-- entry that shows it. NULL: its own fact. The shown entry takes the measures the other lacks.
ALTER TABLE event ADD COLUMN same_as TEXT
