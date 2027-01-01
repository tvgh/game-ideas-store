import { insertSQL, normalizeIdea, parseImport, projectStoredPayload, statsSQL, type NormalizedIdea } from "./catalog.ts";

type Stored = { postid: string; stamp: number; payload: string };
type Batch = ReturnType<typeof parseImport>;

// Only log known field names. Extra payload properties are public data, not log keys.
const fields = new Set([
  "title", "posted_at", "game_type", "prompt", "who", "llm", "models", "tools", "platform",
  "highlight", "media_url", "play_url", "repo_url", "post_url", "source_lang", "hype_note", "evidence",
]);

function nonempty(value: unknown) {
  if (value == null) return false;
  if (typeof value === "string") return !!value.trim();
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

function planImport(batch: Batch, existing: Stored[]) {
  const original = new Map(existing.map(row => [row.postid, projectStoredPayload(row.payload, row.stamp)]));
  const changed = new Map<string, NormalizedIdea>();
  const updated_postids: string[] = [];
  const skipped_postids: string[] = [];
  const updated_fields: string[][] = [];

  for (const raw of batch.ideas) {
    const { postid } = raw;
    const prior = changed.get(postid) ?? original.get(postid);
    if (!prior) {
      changed.set(postid, normalizeIdea(raw, batch));
      continue;
    }

    // Validate supplied values before discarding empty normalized tags or URLs.
    // Fill required fields for a partial update, but never merge generated defaults.
    const incoming = normalizeIdea({
      ...raw,
      title: nonempty(raw.title) ? raw.title : prior.payload.title,
      posted_at: nonempty(raw.posted_at) ? raw.posted_at : prior.payload.posted_at,
    });
    const keys = Object.keys(raw).filter(key =>
      key !== "postid" && key !== "_window" && key !== "_generated_at" &&
      nonempty(raw[key]) && nonempty(incoming.payload[key]) &&
      JSON.stringify(incoming.payload[key]) !== JSON.stringify(prior.payload[key]),
    );
    if (!keys.length) {
      skipped_postids.push(postid);
      continue;
    }
    const patch = Object.fromEntries(keys.map(key => [key, incoming.payload[key]]));
    changed.set(postid, normalizeIdea({ ...prior.payload, ...patch }, {
      generated: incoming.payload._generated_at || batch.generated,
      window: batch.window || incoming.payload._window,
    }));
    updated_postids.push(postid);
    updated_fields.push([...new Set(keys.map(key => fields.has(key) ? key : "other"))]);
  }
  const inserts: NormalizedIdea[] = [];
  const updates = [];
  for (const [id, next] of changed) {
    const previous = original.get(id);
    if (!previous) {
      inserts.push(next);
    } else {
      updates.push({
        payload: next.payload, stamp: next.stamp, tags: next.tags,
        search: { previous: previous.search, next: next.search },
      });
    }
  }
  const details = { updated_postids, skipped_postids, updated_fields };
  const counts = {
    received: batch.ideas.length, added: inserts.length,
    updated: updated_postids.length, skipped: skipped_postids.length,
  };
  return { inserts, updates, details, counts };
}

// Preserve postid references (favorites, search clicks). Keep rowids in SQLite's
// 64-bit integer domain, allocating a new timeline position only for a date change.
const updateSQL = `
  WITH incoming AS MATERIALIZED (
    SELECT key, value, (value->>'stamp')*1000000 AS base FROM json_each(?)
  ), changes AS MATERIALIZED (
    SELECT value, coalesce((SELECT max(id)+1 FROM ideas WHERE id BETWEEN base AND base+999999),base)+key AS next_id
    FROM incoming
  )
  UPDATE ideas SET
    id=CASE WHEN stamp=value->>'stamp' THEN id ELSE next_id END,
    stamp=value->>'stamp', payload=value->'payload', tags=value->'tags', search_text=value->'search'
  FROM changes WHERE ideas.postid=value->>'$.payload.postid'`;

// D1 batches cannot branch in JS. Abort the entire batch on a stale snapshot
// by hitting the singleton catalog's primary key, then re-read and merge again.
const checkSnapshotSQL = `
  INSERT INTO catalog(id) SELECT 1 WHERE EXISTS (
    SELECT 1 FROM json_each(?) snapshot LEFT JOIN ideas ON ideas.postid=snapshot.key
    WHERE ideas.payload IS NOT snapshot.value
  )`;

export async function importIdeas(db: D1Database, text: string) {
  const batch = parseImport(text);
  const ids = [...new Set(batch.ideas.map(item => item.postid))];
  for (let attempt = 0; ; attempt++) {
    const { results } = await db.prepare(
      "SELECT postid, stamp, payload FROM ideas WHERE postid IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(ids)).all<Stored>();
    const snapshot = new Map<string, string | null>(ids.map(id => [id, null]));
    for (const row of results) snapshot.set(row.postid, row.payload);
    const { inserts, updates, details, counts } = planImport(batch, results);
    const outcome = { added_postids: inserts.map(row => row.payload.postid), ...details };
    const timestamp = new Date().toISOString();
    const statements = [db.prepare(checkSnapshotSQL).bind(JSON.stringify(Object.fromEntries(snapshot)))];
    if (updates.length) statements.push(db.prepare(updateSQL).bind(JSON.stringify(updates)));
    if (inserts.length) statements.push(db.prepare(insertSQL).bind(JSON.stringify(inserts)));
    statements.push(
      db.prepare("UPDATE catalog SET last_generated_at=coalesce(?,last_generated_at), last_updated=? WHERE id=1")
        .bind(batch.generated, timestamp),
      db.prepare("INSERT INTO import_batches(timestamp, received, added, updated, skipped, details) VALUES (?,?,?,?,?,?)")
        .bind(timestamp, counts.received, counts.added, counts.updated, counts.skipped, JSON.stringify(outcome)),
      db.prepare(statsSQL),
    );
    try {
      const result = await db.batch<Record<string, unknown>>(statements);
      console.log({ event: "save_batch", timestamp, ...counts, ...details });
      return { ...counts, ...outcome, ...result.at(-1)!.results[0] };
    } catch (err) {
      if (attempt >= 2 || !String(err).includes("UNIQUE constraint failed: catalog.id")) throw err;
    }
  }
}
