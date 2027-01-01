import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../worker/index.ts";

crypto.subtle.timingSafeEqual ??= timingSafeEqual;
const timestamp = "2027-01-01T06:35:00.000Z";
const image = "https://pbs.twimg.com/media/example.jpg";
const id = "9".repeat(30);

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const migration of ["0001_catalog", "0010_import_batches"]) {
    db.exec(readFileSync("migrations/" + migration + ".sql", "utf8"));
  }
  const plans = [];
  const env = {
    MEDIA_CHANGES_TOKEN: "read", SAVE_API_KEY: "write", MEDIA_SYNC_TOKEN: "upload",
    DB: { prepare(sql) {
      assert.match(sql.trim(), /^SELECT/i);
      const statement = db.prepare(sql);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        all() {
          plans.push(db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(r => r.detail).join("\n"));
          return { results: statement.all(...args) };
        },
        first(key) { const row = statement.get(...args); return key ? row?.[key] : row; },
      };
    } },
  };
  function batch(added = [], updated = [], fields = [], skipped = []) {
    const details = { added_postids: added, updated_postids: updated, updated_fields: fields, skipped_postids: skipped };
    db.prepare("INSERT INTO import_batches VALUES(NULL,?,?,?,?,?,?)").run(timestamp,
      added.length + updated.length + skipped.length, added.length, updated.length, skipped.length, JSON.stringify(details));
  }
  const url = "https://example.org/api/media/changes";
  async function request(query, status = 200, token = "read", method = "GET") {
    const headers = { Cookie: "session=login" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await worker.fetch(new Request(url + query, { method, headers }), env);
    assert.equal(response.status, status, query);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  return { db, env, batch, request, plans };
}

test("changes requires its own Bearer before D1, even with a cookie", async t => {
  const { env, request } = fixture(t);
  let calls = 0;
  env.DB.prepare = () => { calls++; throw new Error("offline"); };
  for (const token of ["", "write", "upload", "wrong", "fake"]) await request("?after=0", 401, token);
  await request("?after=0", 405, "read", "POST");
  for (const query of ["", "?after=", "?after=latest&after=1", "?after=1.1", "?after=-1", "?after=1e3",
    "?after=9007199254740992", "?after=0&limit=5"]) await request(query, 400);
  assert.equal(calls, 0);
  await request("?after=0", 503);
  delete env.MEDIA_CHANGES_TOKEN;
  await request("?after=0", 503);
  assert.equal(calls, 1);
});

test("latest, empty and irrelevant pages advance exactly one whole batch", async t => {
  const { request, batch } = fixture(t);
  const empty = (cursor, has_more = false) => ({ cursor, has_more, items: [] });
  for (const after of ["latest", "0"]) assert.deepEqual(await request("?after=" + after), empty(0));
  batch([], [], [], ["1"]);
  batch([], ["1"], [["title"]]);
  assert.deepEqual(await request("?after=latest"), empty(2));
  assert.deepEqual(await request("?after=0"), empty(1, true));
  for (const after of [1, 2]) assert.deepEqual(await request("?after=" + after), empty(2));
  await request("?after=3", 409);
});

test("backfills and repeated changes use current values, added wins, deletions clear references", async t => {
  const { db, request, batch } = fixture(t);
  db.prepare("INSERT INTO ideas(id,postid,stamp,payload) VALUES(1,?,0,?),(2,'2',0,'{}')")
    .run(id, JSON.stringify({ posted_at: "1970-01-01", media_url: image, title: "private" }));
  batch([id], ["1", id, "2", "1", "3"], [["media_url"], ["media_url"], ["media_url"], ["media_url"], ["title"]]);
  const item = (postid, media_url, kind = "updated") => ({ batch_id: 1, imported_at: timestamp, kind, postid, media_url });
  assert.deepEqual(await request("?after=0"), { cursor: 1, has_more: false,
    items: [item(id, image, "added"), item("1", null), item("2", null)] });
});

test("a 1,000 item page uses one PK range scan and one indexed lookup statement", async t => {
  const { request, batch, plans } = fixture(t);
  batch(Array.from({ length: 1000 }, (_, i) => String(i + 1)));
  assert.equal((await request("?after=0")).items.length, 1000);
  assert.equal(plans.length, 2);
  assert.match(plans[0], /INTEGER PRIMARY KEY/);
  assert.match(plans[1], /INDEX .*postid/);
});

test("invalid batch details never appear as a successful empty page", async t => {
  const { request, batch } = fixture(t);
  batch([], ["2"], []);
  batch([42]);
  batch(["4".repeat(31)]);
  batch([], ["1"], ["media_url"]);
  for (let i = 0; i < 4; i++) await request("?after=" + i, 503);
});
