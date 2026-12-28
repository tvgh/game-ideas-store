-- Older Workers preserved game_type in the payload but did not index it.
-- Leave posts and their original IDs intact, including unclassified games.
WITH types AS (
  SELECT id, trim(payload->>'game_type', char(9,10,11,12,13,32,160,12288)) AS label
  FROM ideas WHERE json_type(payload, '$.game_type') = 'text'
)
INSERT INTO tags(kind, value, idea_id)
SELECT 'game_type', lower(label), id FROM types
WHERE length(label) BETWEEN 1 AND 80 AND instr(label, char(0)) = 0
ON CONFLICT(kind, value, idea_id) DO NOTHING;

INSERT INTO facets(kind, value, label, count)
SELECT t.kind, t.value, min(trim(i.payload->>'game_type', char(9,10,11,12,13,32,160,12288))), count(*)
FROM tags t JOIN ideas i ON i.id = t.idea_id
WHERE t.kind = 'game_type'
GROUP BY t.kind, t.value
ON CONFLICT(kind, value) DO UPDATE SET count = excluded.count;
