-- Only successful /save requests are recorded. No game contents or credentials.
CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY,
  timestamp TEXT NOT NULL,
  received INTEGER NOT NULL CHECK (received = added + updated + skipped),
  added INTEGER NOT NULL CHECK (added >= 0),
  updated INTEGER NOT NULL CHECK (updated >= 0),
  skipped INTEGER NOT NULL CHECK (skipped >= 0),
  details TEXT NOT NULL CHECK (json_valid(details))
);

CREATE INDEX tags_by_idea ON tags(idea_id);

-- Imports supply transient projection inputs, just like add_idea. Payload-only
-- admin edits manage their own indexes and do not invoke this trigger.
CREATE TRIGGER reindex_import AFTER UPDATE OF payload ON ideas
WHEN NEW.tags IS NOT NULL
BEGIN
  -- The contentless FTS index needs the exact previous tokens to remove a row.
  INSERT INTO search(search, rowid, search_text) VALUES ('delete', OLD.id, NEW.search_text->>'previous');
  INSERT INTO search(rowid, search_text) VALUES (NEW.id, NEW.search_text->>'next');

  UPDATE daily_tags SET count=count-1
    WHERE day=(OLD.stamp+28800000)/86400000
      AND (kind,value) IN (SELECT kind,value FROM tags WHERE idea_id=OLD.id);
  DELETE FROM daily_tags WHERE day=(OLD.stamp+28800000)/86400000 AND count=0;
  UPDATE facets SET count=count-1
    WHERE (kind,value) IN (SELECT kind,value FROM tags WHERE idea_id=OLD.id);
  DELETE FROM facets WHERE count=0 AND (kind,value) IN (SELECT kind,value FROM tags WHERE idea_id=OLD.id);
  DELETE FROM tags WHERE idea_id=OLD.id;

  -- add_tag_daily increments the new day and dimensions.
  INSERT INTO tags(kind,value,idea_id)
    SELECT value->>'kind', value->>'value', NEW.id FROM json_each(NEW.tags);
  INSERT INTO facets(kind,value,label,count)
    SELECT value->>'kind', value->>'value', value->>'label', 1 FROM json_each(NEW.tags) WHERE true
    ON CONFLICT(kind,value) DO UPDATE SET count=count+1;
  UPDATE ideas SET tags=NULL, search_text=NULL WHERE id=NEW.id;
END;

CREATE TRIGGER move_idea_day AFTER UPDATE OF stamp ON ideas
WHEN (OLD.stamp+28800000)/86400000 != (NEW.stamp+28800000)/86400000
BEGIN
  UPDATE daily_totals SET count=count-1 WHERE day=(OLD.stamp+28800000)/86400000;
  DELETE FROM daily_totals WHERE day=(OLD.stamp+28800000)/86400000 AND count=0;
  INSERT INTO daily_totals(day,count) VALUES ((NEW.stamp+28800000)/86400000,1)
    ON CONFLICT(day) DO UPDATE SET count=count+1;
END;
