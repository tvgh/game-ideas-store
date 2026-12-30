import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { insertSQL, parseBatch } from "../worker/catalog.ts";
import worker from "../worker/index.ts";
import {
  buildFtsMatchQuery,
  extractKeywords,
  normalizeExternalUrl,
  parseRelatedLimit,
  queryRelated,
} from "../worker/related.ts";

const schema0001 = readFileSync("migrations/0001_catalog.sql", "utf8");

function createD1Adapter(db) {
  return {
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) {
          return {
            sql,
            args,
            first: async (col) => {
              const row = db.prepare(sql).get(...args);
              return col ? (row?.[col] ?? null) : (row ?? null);
            },
            all: async () => ({ results: db.prepare(sql).all(...args) }),
          };
        },
        first: async (col) => {
          const row = db.prepare(sql).get();
          return col ? (row?.[col] ?? null) : (row ?? null);
        },
        all: async () => ({ results: db.prepare(sql).all() }),
      };
    },
    async batch(statements) {
      return statements.map(({ sql, args = [] }) => ({
        results: db.prepare(sql).all(...args),
      }));
    },
  };
}

function saveIdeas(db, ideas) {
  const { rows } = parseBatch(JSON.stringify({ ideas }));
  return db
    .prepare(insertSQL)
    .all(JSON.stringify(rows))
    .map((r) => r.postid);
}

test("extractKeywords strips AI/game boilerplate and builds safe FTS5 phrase queries", () => {
  const { titleTerms, allTerms } = extractKeywords({
    title: "FEVER DREAM：恐怖解谜浏览器游戏，Claude Opus 5.6 纯代码生成",
    highlight: "最佳配合耳机体验的密室逃脱玩法 https://example.org @author_handle",
  });
  assert.ok(titleTerms.includes("fever"));
  assert.ok(titleTerms.includes("dream"));
  assert.ok(titleTerms.includes("恐怖"));
  assert.ok(titleTerms.includes("解谜"));
  assert.equal(allTerms.includes("浏览器"), false);
  assert.equal(allTerms.includes("游戏"), false);
  assert.equal(allTerms.includes("claude"), false);
  assert.equal(allTerms.includes("opus"), false);

  const match = buildFtsMatchQuery(["fever", "恐怖"]);
  assert.equal(match, '"fever" OR "恐 怖"');
});

test("normalizeExternalUrl unifies trailing slashes and tracking params without collapsing distinct paths", () => {
  assert.equal(
    normalizeExternalUrl("https://Example.org/play/bike/?utm_source=x&a=1&b=2#top"),
    normalizeExternalUrl("https://example.org/play/bike?b=2&a=1&ref=feed"),
  );
  assert.notEqual(
    normalizeExternalUrl("https://example.org/play?id=1"),
    normalizeExternalUrl("https://example.org/play?id=2"),
  );
});

test("queryRelated ranks by gameplay/type/tools, deduplicates same play_url/title, and caps per-author", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(schema0001);

  saveIdeas(db, [
    {
      postid: "2136990000000000001",
      title: "暗夜古堡：恐怖解谜逃脱游戏",
      game_type: "解谜",
      who: "@alice",
      tools: ["Three.js"],
      models: ["Claude Opus 5.6"],
      platform: "browser",
      highlight: "在黑暗城堡中利用手电筒寻找线索解开机关",
      play_url: "https://games.example.org/night-castle/",
      posted_at: "2026-12-25T10:00:00Z",
    },
    // Exact same game reposted with trailing-slash / UTM difference -> MUST be excluded
    {
      postid: "2136990000000000002",
      title: "暗夜古堡更新版：新增第二章关卡",
      game_type: "解谜",
      who: "@alice",
      tools: ["Three.js"],
      highlight: "在黑暗城堡中利用手电筒寻找线索",
      play_url: "https://games.example.org/night-castle?utm_source=twitter",
      posted_at: "2026-12-26T10:00:00Z",
    },
    // Strong match 1: same genre + FTS keywords ("恐怖", "解谜") even without game_type tag (historical entry)
    {
      postid: "2136990000000000003",
      title: "深夜留守：声音恐怖解谜作品",
      who: "@bob",
      models: ["GPT-6.3 Astra"],
      platform: "browser",
      highlight: "戴耳机寻找线索逃脱房间",
      play_url: "https://games.example.org/midnight-watch",
      posted_at: "2026-12-24T10:00:00Z",
    },
    // Strong match 2: same author @bob second horror puzzle -> should be skipped in Pass 1 due to 1-per-author diversity!
    {
      postid: "2136990000000000004",
      title: "迷雾医院：恐怖解谜冒险",
      game_type: "解谜",
      who: "@bob",
      tools: ["Three.js"],
      highlight: "恐怖解谜逃脱",
      play_url: "https://games.example.org/fog-hospital",
      posted_at: "2026-12-24T11:00:00Z",
    },
    // Strong match 3: same game_type ("解谜") + same engine ("Three.js"), different author @carol
    {
      postid: "2136990000000000005",
      title: "发条钟楼：机关探索作品",
      game_type: "解谜",
      who: "@carol",
      tools: ["Three.js"],
      platform: "browser",
      highlight: "旋转齿轮解开钟楼谜题",
      play_url: "https://games.example.org/clocktower",
      posted_at: "2026-12-23T10:00:00Z",
    },
    // Duplicate of clocktower with identical title -> MUST be deduplicated
    {
      postid: "2136990000000000006",
      title: "发条钟楼：机关探索作品",
      game_type: "解谜",
      who: "@dave",
      tools: ["Three.js"],
      highlight: "旋转齿轮解开钟楼谜题",
      play_url: "https://mirror.example.org/clocktower-copy",
      posted_at: "2026-12-23T12:00:00Z",
    },
    // Match 4: shared FTS ("城堡") + Three.js, different author @erin
    {
      postid: "2136990000000000007",
      title: "古堡守卫：Three.js 3D 城堡防御",
      game_type: "策略",
      who: "@erin",
      tools: ["Three.js"],
      platform: "browser",
      highlight: "在黑暗城堡四周布置火把与机关",
      play_url: "https://games.example.org/castle-guard",
      posted_at: "2026-12-22T10:00:00Z",
    },
    // Unrelated game
    {
      postid: "2136990000000000008",
      title: "水果消消乐",
      game_type: "休闲",
      who: "@frank",
      tools: ["Phaser"],
      platform: "mobile",
      highlight: "点击消除相同水果得分",
      play_url: "https://games.example.org/fruit-match",
      posted_at: "2026-12-27T10:00:00Z",
    },
  ]);

  const d1 = createD1Adapter(db);
  const res = await queryRelated(d1, "2136990000000000001", new URLSearchParams());
  assert.ok(res);
  assert.equal(res.ideas.length, 3);

  const ids = res.ideas.map((i) => i.postid);
  // Self and same-play_url repost excluded
  assert.equal(ids.includes("2136990000000000001"), false);
  assert.equal(ids.includes("2136990000000000002"), false);
  // Unrelated game ranked below the 3 relevant picks
  assert.equal(ids.includes("2136990000000000008"), false);
  // Author @bob appears at most once, and identical-title duplicate (006) is excluded
  const authors = res.ideas.map((i) => i.who);
  assert.equal(new Set(authors).size, 3);
  assert.equal(ids.includes("2136990000000000005"), true);
  assert.equal(ids.includes("2136990000000000006"), false);
});

test("queryRelated falls back to recent games for isolated items and handles 404 / limit validation", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(schema0001);

  saveIdeas(db, [
    { postid: "10", title: "Zyxwvut 独特词", who: "@u1", posted_at: "2026-12-20T00:00:00Z" },
    { postid: "11", title: "滑雪冲刺", who: "@u2", play_url: "https://a.example/1", posted_at: "2026-12-21T00:00:00Z" },
    { postid: "12", title: "太空采矿", who: "@u3", play_url: "https://a.example/2", posted_at: "2026-12-22T00:00:00Z" },
    { postid: "13", title: "像素钓鱼", who: "@u4", play_url: "https://a.example/3", posted_at: "2026-12-23T00:00:00Z" },
  ]);

  const stored = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        return stored.get(req.url)?.clone();
      },
      async put(req, res) {
        stored.set(req.url, res.clone());
      },
    },
  };
  t.after(() => {
    globalThis.caches = prevCaches;
  });

  const env = { DB: createD1Adapter(db), SAVE_API_KEY: "secret" };
  const ctx = { waitUntil(p) { void p; } };

  // Fallback fills 3 items in reverse chronological order
  const ok = await worker.fetch(new Request("https://example.org/ideas/10/related"), env, ctx);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), "public, max-age=0, s-maxage=300");
  const body = await ok.json();
  assert.deepEqual(
    body.ideas.map((i) => i.postid),
    ["13", "12", "11"],
  );
  assert.equal(stored.size, 1);

  // Missing target postid -> 404 (and not cached)
  const missing = await worker.fetch(new Request("https://example.org/ideas/99999/related"), env, ctx);
  assert.equal(missing.status, 404);

  // Invalid limit -> 400
  for (const badLimit of ["0", "7", "-1", "abc"]) {
    assert.throws(() => parseRelatedLimit(badLimit));
    const badRes = await worker.fetch(
      new Request("https://example.org/ideas/10/related?limit=" + badLimit),
      env,
      ctx,
    );
    assert.equal(badRes.status, 400);
  }

  // Every recall query uses primary/FTS indexes without full-table scans or temp B-trees
  for (const [sql, args] of [
    ["SELECT payload FROM ideas WHERE postid = ?", ["10"]],
    [
      "SELECT CAST(i.id AS TEXT) AS id, i.payload, s.rank AS rank FROM search s JOIN ideas i ON i.id = s.rowid WHERE search MATCH ? AND i.postid != ? ORDER BY s.rank LIMIT 36",
      ['"滑 雪"', "10"],
    ],
    [
      "SELECT CAST(i.id AS TEXT) AS id, i.payload FROM tags t CROSS JOIN ideas i ON i.id = t.idea_id WHERE t.kind = ? AND t.value = ? AND i.postid != ? ORDER BY t.idea_id DESC LIMIT ?",
      ["tool", "three.js", "10", 18],
    ],
    ["SELECT CAST(i.id AS TEXT) AS id, i.payload FROM ideas i WHERE i.postid != ? ORDER BY i.id DESC LIMIT 18", ["10"]],
  ]) {
    const plan = db
      .prepare("EXPLAIN QUERY PLAN " + sql)
      .all(...args)
      .map((row) => row.detail)
      .join("\n");
    assert.doesNotMatch(plan, /USE TEMP B-TREE/);
  }
});
