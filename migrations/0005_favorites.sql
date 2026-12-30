CREATE TABLE favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  postid TEXT NOT NULL REFERENCES ideas(postid) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, postid)
);
CREATE INDEX idx_favorites_recent ON favorites(user_id, created_at DESC, postid DESC);
CREATE INDEX idx_favorites_game ON favorites(postid);

ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE auth_flows ADD COLUMN favorite_postid TEXT;
