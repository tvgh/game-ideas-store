// Export the append-only public catalog without a database credential.
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const base = process.argv[2] || "https://ke-wan-ji.yiche.workers.dev";
const output = process.argv[3];
if (!output) throw new Error("Usage: node scripts/export.mjs <base-url> <new-file.json>");

async function get(path) {
  const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

const before = await get("/stats");
const ids = new Set();
const ideas = [];
let cursor = null;
do {
  const params = new URLSearchParams({ limit: "100", fresh: "1" });
  if (cursor) params.set("cursor", cursor);
  const page = await get("/ideas?" + params);
  for (const item of page.ideas) {
    assert.equal(typeof item.postid, "string");
    assert.ok(!ids.has(item.postid), "Duplicate postid");
    ids.add(item.postid);
    ideas.push(item);
  }
  cursor = page.next_cursor;
} while (cursor);
assert.equal(ideas.length, before.total_ideas, "Incomplete snapshot, retry export");
const after = await get("/stats");
assert.equal(after.total_ideas, before.total_ideas, "Catalog changed during export, retry");
const store = {
  ideas,
  total_count: ideas.length,
  last_updated: before.last_updated,
  last_generated_at: before.last_generated_at,
};
await writeFile(output, JSON.stringify(store) + "\n", { flag: "wx" });
console.log("Exported", ideas.length, "ideas");
