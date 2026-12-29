-- Daily rollups for 7/30/90-day dimension trend queries.
-- Day buckets follow UTC+8 calendar days: (epoch_ms + 28800000) / 86400000.
CREATE TABLE daily_totals (
  day INTEGER PRIMARY KEY,
  count INTEGER NOT NULL
);

CREATE TABLE daily_tags (
  day INTEGER NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(day, kind, value)
) WITHOUT ROWID;

INSERT INTO daily_totals(day, count)
SELECT (stamp + 28800000) / 86400000 AS day, count(*)
FROM ideas
GROUP BY day;

INSERT INTO daily_tags(day, kind, value, count)
SELECT ((idea_id / 1000000) + 28800000) / 86400000 AS day, kind, value, count(*)
FROM tags
WHERE kind IN ('game_type', 'model', 'tool', 'platform') AND value != 'unspecified'
GROUP BY day, kind, value;

CREATE TRIGGER add_idea_daily AFTER INSERT ON ideas BEGIN
  INSERT INTO daily_totals(day, count)
  VALUES ((new.stamp + 28800000) / 86400000, 1)
  ON CONFLICT(day) DO UPDATE SET count = count + 1;
END;

CREATE TRIGGER add_tag_daily AFTER INSERT ON tags
WHEN new.kind IN ('game_type', 'model', 'tool', 'platform') AND new.value != 'unspecified'
BEGIN
  INSERT INTO daily_tags(day, kind, value, count)
  VALUES (((new.idea_id / 1000000) + 28800000) / 86400000, new.kind, new.value, 1)
  ON CONFLICT(day, kind, value) DO UPDATE SET count = count + 1;
END;
