import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { insertSQL, Invalid, listQuery, parseBatch } from "../worker/catalog.ts";
import worker from "../worker/index.ts";

const schema = readFileSync("migrations/0001_catalog.sql", "utf8");
const seed = readFileSync("ideas.json", "utf8");
const sample = readFileSync("sample.json", "utf8");

// node:sqlite treats SQLite's numbered placeholders as named keys.
const bindings = (args) => Object.fromEntries(args.map((value, i) => ["?" + (i + 1), value]));

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  function save(text) {
    return db
      .prepare(insertSQL)
      .all(JSON.stringify(parseBatch(text).rows))
      .map((x) => x.postid);
  }
  function list(query) {
    const { sql, args, limit } = listQuery(new URLSearchParams(query));
    return db
      .prepare(sql)
      .all(bindings(args))
      .slice(0, limit)
      .map((row) => ({ ...JSON.parse(row.payload), cursor: row.cursor }));
  }
  return { db, save, list };
}

test("numeric and quoted post IDs are exact and deduplicate across requests", () => {
  const { db, save } = fixture();
  assert.deepEqual(save(sample), ["2136465732909281480"]);
  assert.deepEqual(save(sample.replace("2136465732909281480", '"2136465732909281480"')), []);
  assert.equal(db.prepare("SELECT total FROM catalog").get().total, 1);
  assert.equal(db.prepare("SELECT count FROM facets WHERE kind='model'").get().count, 1);
});

test("save preserves prompt text and only stores legacy fields when supplied", () => {
  const { save, list } = fixture();
  save(sample);
  const [current] = list("");
  assert.equal(current.prompt, "");
  assert.equal(list("lang=unspecified").length, 0);
  for (const key of ["source_lang", "evidence", "hype_note"]) assert.equal(key in current, false);

  const base = { title: "赛车", posted_at: "2026-01-01T00:00:00Z" };
  const prompt = "做一个赛车游戏。\n  按住空格漂移，松开加速。";
  const legacy = { source_lang: "en", evidence: "playable", hype_note: "旧版备注" };
  const ideas = [
    { ...base, postid: "1", prompt },
    { ...base, postid: "2", ...legacy },
    { ...base, postid: "3", prompt: null },
  ];
  save(JSON.stringify({ ideas }));
  const saved = list("");
  assert.equal(saved.find((idea) => idea.postid === "1").prompt, prompt);
  assert.equal(saved.find((idea) => idea.postid === "3").prompt, "");
  const [old] = list("lang=en&q=旧版备注");
  assert.equal(old.prompt, "");
  for (const [key, value] of Object.entries(legacy)) assert.equal(old[key], value);
});

test("prompt filter ignores blank text and combines with other resources, search and pagination", () => {
  const { db, save, list } = fixture();
  const base = { title: "赛车", posted_at: "2026-01-01T00:00:00Z", play_url: "https://example.org/play" };
  const ideas = [undefined, null, "", " \t\n　\u00a0", "  漂移\n", "加速"].map((prompt, index) => ({
    ...base, postid: String(index + 1), prompt, repo_url: index === 4 ? "https://example.org/code" : null,
  }));
  save(JSON.stringify({ ideas }));
  assert.equal(list("prompt=0").length, ideas.length);
  const first = list("prompt=1&limit=1");
  assert.deepEqual(first.map(i => i.postid), ["6"]);
  assert.deepEqual(list("prompt=1&cursor=" + first[0].cursor).map(i => i.postid), ["5"]);
  const combined = "prompt=1&playable=1&repo=1&q=赛车";
  assert.deepEqual(list(combined).map(i => i.postid), ["5"]);
  const { countQuery } = listQuery(new URLSearchParams(combined));
  assert.equal(db.prepare(countQuery.sql).get(bindings(countQuery.args)).total, 1);
});

test("prompt migration indexes existing text once without changing stored games", () => {
  const { db, save, list } = fixture();
  const migration = readFileSync("migrations/0009_prompt.sql", "utf8");
  const base = { title: "赛车", posted_at: "2026-01-01T00:00:00Z" };
  const prompts = [undefined, null, 42, [], "", "\t\n　\u2003\ufeff", "  起跑\n"];
  const { rows } = parseBatch(JSON.stringify({ ideas: prompts.map((_, i) => ({ ...base, postid: i + 1 })) }));
  rows.forEach((row, i) => { row.payload.prompt = prompts[i]; });
  db.prepare(insertSQL).run(JSON.stringify(rows));
  save(JSON.stringify({ ideas: [{ ...base, postid: 8, prompt: "转弯" }] }));
  const before = list("");
  db.exec(migration);
  db.exec(migration);
  assert.deepEqual(list(""), before);
  assert.deepEqual(list("prompt=1").map(i => i.postid), ["8", "7"]);
  assert.equal(db.prepare("SELECT count FROM facets WHERE kind='has' AND value='prompt'").get().count, 2);
});

test("multi-row insert, duplicate in batch and stable cursor at matching timestamps", () => {
  const { save, list } = fixture();
  const send = (ids) =>
    save(
      JSON.stringify({
        ideas: ids.map((postid) => ({
          postid,
          title: "赛车游戏",
          posted_at: "2026-01-01T00:00:00Z",
          tools: ["Godot", "GODOT"],
        })),
      }),
    );
  assert.deepEqual(send([1, 2, 2, 3]), ["1", "2", "3"]);
  assert.deepEqual(send([4, 5, 1]), ["4", "5"]);
  for (const query of ["", "q=赛车", "tool=godot", "sort=oldest"]) {
    const first = list(query + "&limit=2");
    const second = list(query + "&cursor=" + first.at(-1).cursor);
    const actual = [...first, ...second].map((row) => row.postid);
    assert.equal(new Set(actual).size, 5);
    assert.deepEqual(
      actual,
      list(query).map((row) => row.postid),
    );
    assert.deepEqual(list(query + "&offset=2"), second);
  }
});

test("filtered totals deduplicate matches and ignore page size and ranking", () => {
  const { db, save } = fixture();
  save(JSON.stringify({ ideas: [["A", "B"], ["B"], ["C"]].map((tools, i) => ({
    postid: String(i + 1), title: "赛车", tools, posted_at: "2026-01-01T00:00:00Z",
  })) }));
  for (const extra of ["", "&q=赛车", "&sort=favorites_7d"]) {
    const params = new URLSearchParams("tool=A&tool=B&limit=1" + extra);
    const { countQuery } = listQuery(params);
    assert.equal(db.prepare(countQuery.sql).get(bindings(countQuery.args)).total, 2);
  }
  assert.equal(listQuery(new URLSearchParams("tool=A&cursor=2")).countQuery, undefined);
});

test("game types are optional, counted once and filterable across pages", () => {
  const { db, save, list } = fixture();
  const ideas = ["  RPG ", "rpg", "模拟", "竞技", "", "  ", null, undefined].map((game_type, i) => ({
    postid: String(i + 1), title: "赛车", game_type, posted_at: "2026-01-01T00:00:00Z",
    platform: i === 0 ? "browser" : "mobile",
  }));
  save(JSON.stringify({ ideas }));
  save(JSON.stringify({ ideas: [{ ...ideas[0], game_type: "竞技" }] }));
  assert.equal(list("").length, 8);
  assert.deepEqual(
    db.prepare("SELECT value,label,count FROM facets WHERE kind='game_type' ORDER BY value").all()
      .map(({ value, label, count }) => [value, label, count]),
    [["rpg", "RPG", 2], ["模拟", "模拟", 1], ["竞技", "竞技", 1]],
  );
  const query = "game_type=RPG&game_type=模拟";
  const [first] = list(query + "&limit=1");
  assert.equal(first.game_type, "模拟");
  assert.deepEqual(list(query + "&cursor=" + first.cursor).map(i => i.game_type), ["rpg", "RPG"]);
  assert.deepEqual(list(query + "&q=赛车&platform=browser").map(i => i.postid), ["1"]);
  for (const game_type of [["模拟"], 42, "a".repeat(81)]) {
    assert.throws(() => save(JSON.stringify({ ideas: [{ ...ideas[0], game_type }] })), /Invalid game_type/);
  }
});

test("game type migration indexes existing payloads without rewriting or double-counting them", () => {
  const { db, save, list } = fixture();
  const migration = readFileSync("migrations/0002_game_type.sql", "utf8");
  const idea = { title: "Game", posted_at: "2026-01-01T00:00:00Z" };
  const { rows } = parseBatch(JSON.stringify({ ideas: [1, 2, 3, 4, 5].map(postid => ({ ...idea, postid })) }));
  for (const [i, value] of [" RPG ", "\t", undefined, null, ["动作"]].entries()) {
    rows[i].payload.game_type = value;
  }
  db.prepare(insertSQL).run(JSON.stringify(rows));
  save(JSON.stringify({ ideas: [{ ...idea, postid: 6, game_type: "rpg" }] }));
  const before = list("");
  db.exec(migration);
  db.exec(migration);
  assert.deepEqual(list(""), before);
  assert.deepEqual(list("game_type=rpg").map(i => i.postid), ["6", "1"]);
  assert.deepEqual(db.prepare("SELECT count FROM facets WHERE kind='game_type'").all().map(f => f.count), [2]);
});

test("Chinese FTS, multiple facets, sort, metadata and indexes", () => {
  const { db, save, list } = fixture();
  // The legacy catalog grows independently of the API's 1,000-row batch limit.
  const { ideas, ...metadata } = JSON.parse(seed, (key, value, context) =>
    key === "postid" && typeof value === "number" ? context.source : value,
  );
  for (let start = 0; start < ideas.length; start += 1000) {
    const rows = ideas.slice(start, start + 1000);
    const batch = JSON.stringify({ ...metadata, ideas: rows });
    assert.equal(save(batch).length, rows.length);
    assert.deepEqual(save(batch), []);
  }
  assert.equal(db.prepare("SELECT total FROM catalog").get().total, ideas.length);
  assert.equal(list("q=滑板")[0].postid, "2136672703889482144");
  assert.ok(list("q=滑板")[0]._generated_at);
  assert.ok(list("platform=browser&model=opus+5.6").length);
  assert.ok(
    list("tool=three.js&tool=blender").every((idea) =>
      idea.tools.some((t) => ["three.js", "blender"].includes(t.toLowerCase())),
    ),
  );
  assert.ok(list("playable=1&repo=1").every((i) => i.play_url && i.repo_url));
  assert.ok(list("sort=oldest")[0].posted_at < list("")[0].posted_at);
  for (const q of ["q=游戏", "game_type=竞技", "tool=blender", "tool=blender&tool=three.js", "platform=browser&lang=en", "prompt=1"]) {
    const { sql, args } = listQuery(new URLSearchParams(q));
    const plan = db
      .prepare("EXPLAIN QUERY PLAN " + sql)
      .all(bindings(args))
      .map((row) => row.detail);
    assert.doesNotMatch(plan.join("\n"), /USE TEMP B-TREE|SCAN i\b/);
  }
});

test("save batch accepts 1000 ideas and rejects 1001", () => {
  const idea = (postid) => ({
    postid: String(postid),
    title: "Game",
    posted_at: "2026-01-01T00:00:00Z",
  });
  const batch = (count) => JSON.stringify({ ideas: Array.from({ length: count }, (_, i) => idea(i + 1)) });
  assert.equal(parseBatch(batch(1000)).rows.length, 1000);
  assert.throws(() => parseBatch(batch(1001)), Invalid);
});

test("invalid requests cannot write data or inject query syntax", () => {
  const { db, save, list } = fixture();
  for (const input of [
    "{}",
    "null",
    "{",
    sample.replace("https:", "javascript:"),
    sample.replace("2136465732909281480", "1e8"),
  ]) {
    assert.throws(() => save(input), Invalid);
  }
  assert.equal(db.prepare("SELECT total FROM catalog").get().total, 0);
  for (const q of ["limit=0", "limit=101", "offset=-1", "cursor=0x10", "q=***"]) {
    assert.throws(() => list(q), Invalid);
  }
  save(sample);
  assert.equal(list("tool=' OR 1=1--").length, 0);
  assert.equal(list('q=" OR *').length, 0);
});

test("missing credentials fail before accessing D1", async () => {
  const request = () => new Request("https://example.org/save", { method: "POST", body: sample });
  assert.equal((await worker.fetch(request(), {}, {})).status, 503);
  assert.equal((await worker.fetch(request(), { SAVE_API_KEY: "required" }, {})).status, 401);
});

function saveFixture(t) {
  // Workers exposes timingSafeEqual on SubtleCrypto, Node exposes it in node:crypto.
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = timingSafeEqual;
    t.after(() => delete crypto.subtle.timingSafeEqual);
  }
  const log = t.mock.method(console, "log", () => {});
  const { db, list } = fixture();
  for (const name of ["0003_trends", "0004_auth", "0005_favorites", "0008_search_clicks", "0010_import_batches"]) {
    db.exec(readFileSync(`migrations/${name}.sql`, "utf8"));
  }
  t.after(() => db.close());
  const DB = {
    prepare: (sql) => ({
      sql,
      bind: (...args) => ({ sql, args, all: async () => ({ results: db.prepare(sql).all(...args) }) }),
    }),
    batch(statements) {
      db.exec("BEGIN");
      try {
        const result = statements.map(({ sql, args = [] }) => ({ results: db.prepare(sql).all(...args) }));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const save = (ideas, generated_at) =>
    worker.fetch(
      new Request("https://example.org/save", {
        method: "POST",
        headers: { Authorization: "Bearer test" },
        body: JSON.stringify({ ideas, generated_at }),
      }),
      { DB, SAVE_API_KEY: "test" },
      {},
    );
  return { db, list, save, log, DB };
}

test("POST /save logs one count summary per committed batch, including duplicate-only retries", async (t) => {
  const { save, log } = saveFixture(t);
  const idea = { postid: "1", title: "Game", posted_at: "2026-01-01T00:00:00Z" };
  const other = { ...idea, postid: "2" };
  assert.equal((await save([{}])).status, 400);
  for (const prompt of [42, ["text"], {}, "bad\0text"]) {
    const response = await save([idea, { ...other, prompt }]);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { detail: "Invalid prompt" });
  }
  for (const [ideas, added, skipped] of [
    [[idea], 1, 0],
    [[idea, other, other], 1, 2],
    [[idea, idea], 0, 2],
  ]) {
    const result = await (await save(ideas)).json();
    assert.equal(result.added, added);
    assert.equal(result.skipped, skipped);
    assert.equal(new Date(result.last_updated).toISOString(), result.last_updated);
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      {
        event: "save_batch", timestamp: result.last_updated, received: ideas.length, added, updated: 0, skipped,
        updated_postids: [], skipped_postids: result.skipped_postids, updated_fields: [],
      },
    ]);
  }
  assert.equal(log.mock.callCount(), 3);
});

test("sort=favorites, favorites_7d, favorites_30d and searches order and paginate correctly", async () => {
  const { db, save, list } = fixture();
  db.exec(readFileSync("migrations/0004_auth.sql", "utf8"));
  db.exec(readFileSync("migrations/0005_favorites.sql", "utf8"));
  db.exec(readFileSync("migrations/0008_search_clicks.sql", "utf8"));
  save(
    JSON.stringify({
      ideas: [
        { postid: "1", title: "Alpha", posted_at: "2026-01-01T00:00:00Z", tools: ["godot"] },
        { postid: "2", title: "Beta", posted_at: "2026-01-02T00:00:00Z", tools: ["godot", "blender"] },
        { postid: "3", title: "Gamma", posted_at: "2026-01-03T00:00:00Z", tools: ["blender"] },
        { postid: "4", title: "Delta", posted_at: "2026-01-04T00:00:00Z", tools: ["godot"] },
      ],
    }),
  );
  for (const id of ["u1", "u2", "u3"]) {
    db.prepare("INSERT INTO users (id, created_at, updated_at) VALUES (?, 1, 1)").run(id);
  }
  const now = 1_800_000_000_000;
  const day = 86_400_000;
  // postid 2: 3 favorites (all > 30d old)
  // postid 1: 2 favorites (1 within 20d, 1 within 2d)
  // postid 4: 1 favorite (within 1d)
  // postid 3: 0 favorites
  for (const [uid, postid, createdAt] of [
    ["u1", "2", now - 40 * day],
    ["u2", "2", now - 35 * day],
    ["u3", "2", now - 31 * day],
    ["u1", "1", now - 20 * day],
    ["u2", "1", now - 2 * day],
    ["u1", "4", now - 1 * day],
  ]) {
    db.prepare("INSERT INTO favorites (user_id, postid, created_at) VALUES (?, ?, ?)").run(uid, postid, createdAt);
  }

  const listAt = (query) => {
    const { sql, args, limit } = listQuery(new URLSearchParams(query), now);
    return db
      .prepare(sql)
      .all(bindings(args))
      .slice(0, limit)
      .map((row) => ({ ...JSON.parse(row.payload), cursor: row.cursor }));
  };

  assert.deepEqual(
    listAt("sort=favorites").map((i) => i.postid),
    ["2", "1", "4", "3"],
  );
  // 30d: postid 1 has 2, postid 4 has 1, postid 2 & 3 have 0 (tie-broken by newest id: 3 before 2)
  assert.deepEqual(
    listAt("sort=favorites_30d").map((i) => i.postid),
    ["1", "4", "3", "2"],
  );
  // 7d: postid 1 has 1, postid 4 has 1 (tie-broken by newest id: 4 before 1), postid 3 & 2 have 0
  assert.deepEqual(
    listAt("sort=favorites_7d").map((i) => i.postid),
    ["4", "1", "3", "2"],
  );

  const page1 = listAt("sort=favorites&limit=2");
  assert.deepEqual(
    page1.map((i) => i.postid),
    ["2", "1"],
  );
  const page2 = listAt("sort=favorites&limit=2&cursor=" + encodeURIComponent(page1[1].cursor));
  assert.deepEqual(
    page2.map((i) => i.postid),
    ["4", "3"],
  );
  assert.deepEqual(
    listAt("sort=favorites&tool=godot&tool=blender").map((i) => i.postid),
    ["2", "1", "4", "3"],
  );
  assert.throws(() => listQuery(new URLSearchParams("sort=favorites&cursor=12345")), Invalid);
  assert.throws(() => listQuery(new URLSearchParams("cursor=1:12345")), Invalid);

  // Search clicks endpoint & sort=searches
  const DB = {
    prepare: (sql) => ({
      bind: (...args) => ({
        run: () => db.prepare(sql).run(...args),
        all: () => ({ results: db.prepare(sql).all(...args) }),
      }),
    }),
  };
  const click = (postid, method = "POST") =>
    worker.fetch(new Request(`https://example.org/ideas/${postid}/search-click`, { method }), { DB }, {});
  assert.equal((await click("3", "GET")).status, 405);
  assert.equal((await click("3")).status, 204);
  assert.equal((await click("3")).status, 204);
  assert.equal((await click("1")).status, 204);
  assert.equal((await click("999999")).status, 204);
  assert.equal(db.prepare("SELECT count FROM search_clicks WHERE postid='999999'").get(), undefined);
  assert.deepEqual(
    list("sort=searches").map((i) => i.postid),
    ["3", "1", "4", "2"],
  );
});

test("POST /save merges nonempty duplicate fields and logs updated and skipped IDs", async (t) => {
  const { list, save, log, db } = saveFixture(t);
  const postid = "2138778420020723776";
  const original = {
    postid, title: "Planet Forest", posted_at: "2026-12-31T23:24:46Z", tools: ["Godot"],
    models: ["Claude"], platform: "browser", source_lang: "en", who: "Sam", play_url: "https://example.com",
  };
  await save([original]);
  const prompt = "  new prompt\n  line 2  ";
  const change = { postid, prompt, who: "  ", source_lang: null, tools: [], models: [" "], play_url: "" };
  const result = await (await save([change, { ...original, prompt: "   " }])).json();
  assert.deepEqual([result.added, result.updated, result.skipped, result.total], [0, 1, 1, 1]);
  assert.deepEqual(result.updated_postids, [postid]);
  assert.deepEqual(result.skipped_postids, [postid]);
  const [event] = log.mock.calls.at(-1).arguments;
  assert.deepEqual(event.updated_fields, [["prompt"]]);
  assert.deepEqual(event.updated_postids, [postid]);
  assert.deepEqual(event.skipped_postids, [postid]);
  assert.doesNotMatch(JSON.stringify(event), /new prompt|Planet Forest/);
  const [game] = list("prompt=1&tool=godot&lang=en&platform=browser&playable=1");
  for (const [key, value] of Object.entries({ ...original, prompt })) assert.deepEqual(game[key], value);
  const retry = await (await save([change], "2027-01-01T00:00:00Z")).json();
  assert.deepEqual([retry.updated, retry.skipped], [0, 1]);
  assert.equal(db.prepare("SELECT count FROM facets WHERE value='prompt'").get().count, 1);
});

test("POST /save overwrites changed data and keeps search, dates, facets and user activity consistent", async (t) => {
  const { db, list, save } = saveFixture(t);
  const base = { title: "Oldname", posted_at: "2026-01-01T00:00:00Z", tools: ["Godot"], prompt: "old" };
  const ideas = ["1", "2"].map(postid => ({ ...base, postid }));
  await save(ideas);
  db.exec(`INSERT INTO users (id, created_at, updated_at) VALUES ('u',1,1);
           INSERT INTO favorites VALUES ('u','1',1);
           INSERT INTO search_clicks VALUES ('1',3,1);`);
  const changes = ideas.map(i => ({
    ...i, title: "Newname", tools: ["Unity"], posted_at: "2026-01-02T00:00:00Z", prompt: "updated",
  }));
  const r = await (await save(changes)).json();
  assert.equal(r.updated, 2);
  assert.equal(r.total, 2);
  assert.equal(list("q=Oldname").length, 0);
  assert.equal(list("tool=Godot").length, 0);
  assert.equal(list("tool=Unity&q=Newname&prompt=1").length, 2);
  assert.equal(list("")[0].prompt, "updated");
  assert.equal(db.prepare("SELECT count FROM favorites JOIN search_clicks USING (postid)").get().count, 3);
  assert.deepEqual(db.prepare("SELECT value,count FROM facets WHERE kind='tool'").all().map(x => [x.value,x.count]), [["unity",2]]);
  const day = Math.floor(Date.parse(changes[0].posted_at) / 86400000);
  assert.deepEqual(db.prepare("SELECT * FROM daily_totals").all().map(x => [x.day,x.count]), [[day,2]]);
  assert.deepEqual(db.prepare("SELECT * FROM daily_tags WHERE kind='tool'").all().map(x => [x.day,x.value,x.count]), [[day,"unity",2]]);
});

test("POST /save processes duplicates in order and rejects invalid batches atomically", async (t) => {
  const { db, list, save, log } = saveFixture(t);
  const initial = { postid: "1", title: "Game", posted_at: "2026-01-01T00:00:00Z" };
  const r = await (await save([initial, { postid: "1", prompt: "first" }, { postid: "1", prompt: "last" }, initial])).json();
  assert.deepEqual([r.added, r.updated, r.skipped, r.total], [1, 2, 1, 1]);
  assert.equal(list("prompt=1")[0].prompt, "last");
  assert.equal((await save([{ postid: "1", prompt: "bad" }, { postid: "2", prompt: "missing title and time" }])).status, 400);
  assert.equal(list("")[0].prompt, "last");
  assert.equal(log.mock.callCount(), 1);
  const rows = db.prepare("SELECT * FROM import_batches").all();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].received, rows[0].added, rows[0].updated, rows[0].skipped], [4, 1, 2, 1]);
  assert.deepEqual(JSON.parse(rows[0].details).updated_postids, ["1", "1"]);
});

test("racing duplicate saves merge against the latest snapshot and log each commit once", async t => {
  const { save, db, list, log } = saveFixture(t);
  const postid = "1";
  await save([{ postid, title: "First", posted_at: "2027-01-01T00:00:00Z" }]);
  const [title, prompt] = await Promise.all([
    save([{ postid, title: "Second" }]),
    save([{ postid, prompt: "sample" }]),
  ]);
  assert.equal((await title.json()).updated, 1);
  assert.equal((await prompt.json()).updated, 1);
  assert.equal(list("q=First").length, 0);
  assert.equal(list("q=Second&prompt=1")[0].prompt, "sample");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM import_batches").get().n, 3);
  assert.equal(log.mock.callCount(), 3);
});

test("a failed import history insert rolls back the games and all projections", async t => {
  const { save, db, list, log } = saveFixture(t);
  const original = { postid: "1", title: "Before", posted_at: "2027-01-01T00:00:00Z" };
  await save([original]);
  db.exec("CREATE TRIGGER fail_batch BEFORE INSERT ON import_batches BEGIN SELECT RAISE(ABORT, 'write failed'); END;");
  t.mock.method(console, "error", () => {});
  const result = await save([{ postid: "1", title: "After", prompt: "new" }, { ...original, postid: "2" }]);
  assert.equal(result.status, 503);
  assert.equal(list("q=Before").length, 1);
  assert.equal(list("q=After").length, 0);
  assert.equal(list("prompt=1").length, 0);
  assert.equal(db.prepare("SELECT total FROM catalog").get().total, 1);
  assert.equal(log.mock.callCount(), 1);
});
