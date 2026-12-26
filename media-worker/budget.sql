-- This lives only in the dedicated media budget DB, never in the catalog.
CREATE TABLE IF NOT EXISTS budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL DEFAULT '',
  operations INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO budget(id) VALUES (1);
