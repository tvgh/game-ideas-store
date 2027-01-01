type Batch = {
  id: number; timestamp: string; added: number; updated: number; skipped: number; details: string;
};

function postids(value: unknown, count: number): value is string[] {
  return Array.isArray(value) && value.length === count &&
    value.every(id => typeof id === "string" && /^\d{1,30}$/.test(id));
}

function candidates(batch: Batch) {
  const { added_postids, updated_postids, updated_fields, skipped_postids } = JSON.parse(batch.details);
  if (!Number.isSafeInteger(batch.id) || batch.id <= 0 ||
      new Date(batch.timestamp).toISOString() !== batch.timestamp ||
      !postids(added_postids, batch.added) || new Set(added_postids).size !== batch.added ||
      !postids(updated_postids, batch.updated) || !postids(skipped_postids, batch.skipped) ||
      !Array.isArray(updated_fields) || updated_fields.length !== batch.updated) {
    throw new Error("Invalid import batch");
  }
  const kinds = new Map<string, "added" | "updated">();
  for (const id of added_postids) kinds.set(id, "added");
  updated_postids.forEach((id, i) => {
    const fields = updated_fields[i];
    if (!Array.isArray(fields) || !fields.length || fields.some(key => typeof key !== "string" || !key)) {
      throw new Error("Invalid import fields");
    }
    if (fields.includes("media_url") && !kinds.has(id)) kinds.set(id, "updated");
  });
  return kinds;
}

async function latest(db: D1Database) {
  const cursor = await db.prepare("SELECT coalesce(max(id),0) AS cursor FROM import_batches").first<number>("cursor");
  if (cursor === null || !Number.isSafeInteger(cursor) || cursor < 0) throw new Error("Invalid batch cursor");
  return cursor;
}

// Null signals a restored database whose high-water mark predates the local cursor.
export async function mediaChanges(db: D1Database, after: number | "latest") {
  if (after === "latest") return { cursor: await latest(db), has_more: false, items: [] };
  const { results: batches } = await db.prepare(
    "SELECT id,timestamp,added,updated,skipped,details FROM import_batches WHERE id > ? ORDER BY id ASC LIMIT 2",
  ).bind(after).all<Batch>();
  const batch = batches[0];
  if (!batch) {
    if (after > 0 && after > await latest(db)) return null;
    return { cursor: after, has_more: false, items: [] };
  }

  const kinds = candidates(batch);
  const media = new Map<string, string | null>();
  if (kinds.size) {
    const { results } = await db.prepare(
      "SELECT postid, payload->>'media_url' AS media_url FROM ideas WHERE postid IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify([...kinds.keys()])).all<{ postid: string; media_url: string | null }>();
    for (const row of results) media.set(row.postid, row.media_url || null);
  }
  const items = Array.from(kinds, ([postid, kind]) => ({
    batch_id: batch.id, imported_at: batch.timestamp, kind, postid, media_url: media.get(postid) ?? null,
  }));
  return { cursor: batch.id, has_more: batches.length > 1, items };
}
