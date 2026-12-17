-- How each reading of a connector account went, for the diagnostic panel (see accounts.rs): when,
-- how long, what it brought, the error (coded JSON) and the details the connector reported
-- (lists declared by the manifest's `diagnostics`, JSON). Only the last 30 readings of an account
-- are kept, none older than 30 days, and they go with the account.
CREATE TABLE IF NOT EXISTS connector_reading (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  account_id  TEXT NOT NULL REFERENCES connector_account(id) ON DELETE CASCADE,
  at          TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  ok          INTEGER NOT NULL,
  added       INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  details     TEXT
);
CREATE INDEX IF NOT EXISTS connector_reading_account ON connector_reading (account_id, at);
