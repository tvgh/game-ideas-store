-- The catalog is append-only. Each accepted post updates every projection atomically.
CREATE TABLE catalog (
  id INTEGER PRIMARY KEY CHECK (id=1),
  total INTEGER NOT NULL DEFAULT 0,
  last_generated_at TEXT,
  last_updated TEXT
);
INSERT INTO catalog (id) VALUES (1);

CREATE TABLE ideas (
  id INTEGER PRIMARY KEY,
  postid TEXT NOT NULL UNIQUE,
  stamp INTEGER NOT NULL CHECK (id / 1000000 = stamp),
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  tags TEXT,
  search_text TEXT
);


CREATE TABLE tags (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  idea_id INTEGER NOT NULL,
  PRIMARY KEY(kind, value, idea_id)
) WITHOUT ROWID;
CREATE TABLE facets (
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  label TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(kind, value)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE search USING fts5(search_text, content='');

CREATE TRIGGER add_idea AFTER INSERT ON ideas BEGIN
  UPDATE catalog SET total=total+1 WHERE id=1;
  INSERT INTO search(rowid, search_text) VALUES (new.id, new.search_text);
  INSERT INTO tags(kind, value, idea_id)
    SELECT value->>'kind', value->>'value', new.id FROM json_each(new.tags);
  INSERT INTO facets(kind, value, label, count)
    SELECT value->>'kind', value->>'value', value->>'label', 1 FROM json_each(new.tags) WHERE true
    ON CONFLICT(kind,value) DO UPDATE SET count=count+1;
  -- Clear transient index input once it is projected, retaining just one copy of the post.
  UPDATE ideas SET tags=NULL, search_text=NULL WHERE id=new.id;
END;
