CREATE TABLE search_clicks (
  postid TEXT PRIMARY KEY REFERENCES ideas(postid) ON DELETE CASCADE,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_favorites_game_created ON favorites(postid, created_at);
