-- Match String.trim() in the Worker and the detail view, including Unicode whitespace.
INSERT INTO tags(kind, value, idea_id)
SELECT 'has', 'prompt', id FROM ideas
WHERE json_type(payload, '$.prompt') = 'text'
  AND trim(payload->>'prompt', char(
    9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,
    8200,8201,8202,8232,8233,8239,8287,12288,65279
  )) <> ''
ON CONFLICT(kind, value, idea_id) DO NOTHING;

INSERT INTO facets(kind, value, label, count)
SELECT kind, value, value, count(*) FROM tags
WHERE kind = 'has' AND value = 'prompt'
GROUP BY kind, value
ON CONFLICT(kind, value) DO UPDATE SET count = excluded.count;
