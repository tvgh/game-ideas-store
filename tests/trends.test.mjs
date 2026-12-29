import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { insertSQL, Invalid, parseBatch } from "../worker/catalog.ts";
import worker from "../worker/index.ts";
import {
  buildTrends,
  dayToDate,
  epochToDay,
  parseTrendDays,
  queryTrends,
} from "../worker/trends.ts";
import { parseSearch, stringifySearch, validateSearch } from "../web/src/lib/game-link.ts";
import {
  describeCountAndShare,
  describeDimensionTotal,
  describeGrowthBadge,
  describeShareDelta,
  describeSparkline,
  fetchTrends,
  formatGrowthBadge,
  formatShareDelta,
  sortTrendItems,
} from "../web/src/lib/trends.ts";

const schema0001 = readFileSync("migrations/0001_catalog.sql", "utf8");
const schema0002 = readFileSync("migrations/0002_game_type.sql", "utf8");
const schema0003 = readFileSync("migrations/0003_trends.sql", "utf8");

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

test("0003_trends migration backfills existing rows and triggers keep daily rollups exact", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(schema0001);
  db.exec(schema0002);

  // Pre-migration data: note 2026-12-20T17:00:00Z is 2026-12-21 01:00 in UTC+8.
  saveIdeas(db, [
    {
      postid: "101",
      title: "Pre Game 1",
      game_type: "动作",
      platform: "browser",
      models: ["Opus 5.6", "Claude Opus 5.6"],
      tools: ["Three.js"],
      source_lang: "en",
      play_url: "https://example.org/play1",
      posted_at: "2026-12-20T17:00:00Z",
    },
    {
      postid: "102",
      title: "Pre Game 2",
      platform: "unspecified",
      models: ["Gemini"],
      tools: ["Three.js", "Blender"],
      source_lang: "ja",
      posted_at: "2026-12-21T04:00:00Z",
    },
  ]);

  db.exec(schema0003);

  // Post-migration inserts + duplicate retry
  assert.deepEqual(
    saveIdeas(db, [
      {
        postid: "102",
        title: "Duplicate Ignored",
        game_type: "策略",
        platform: "mobile",
        models: ["Grok"],
        posted_at: "2026-12-21T04:00:00Z",
      },
      {
        postid: "103",
        title: "Post Game 3",
        game_type: "策略",
        platform: "mobile",
        models: ["Astra 6.3"],
        tools: ["Godot"],
        posted_at: "2026-12-28T10:00:00Z",
      },
    ]),
    ["103"],
  );

  const dayDec21 = epochToDay(Date.parse("2026-12-20T17:00:00Z"));
  const dayDec28 = epochToDay(Date.parse("2026-12-28T10:00:00Z"));
  assert.equal(dayToDate(dayDec21), "2026-12-21");
  assert.equal(dayToDate(dayDec28), "2026-12-28");

  const totals = db.prepare("SELECT day, count FROM daily_totals ORDER BY day").all();
  assert.deepEqual(
    totals.map((r) => [r.day, r.count]),
    [
      [dayDec21, 2],
      [dayDec28, 1],
    ],
  );

  // unspecified, lang, and has must never pollute daily_tags
  const badKinds = db
    .prepare("SELECT count(*) AS n FROM daily_tags WHERE value='unspecified' OR kind IN ('lang','has')")
    .get();
  assert.equal(badKinds.n, 0);

  const dec21Tools = db
    .prepare("SELECT value, count FROM daily_tags WHERE day=? AND kind='tool' ORDER BY value")
    .all(dayDec21);
  assert.deepEqual(
    dec21Tools.map((r) => [r.value, r.count]),
    [
      ["blender", 1],
      ["three.js", 2],
    ],
  );
});

test("queryTrends computes 7d full baseline, 30d daily_avg baseline, and 90d no-prior baseline accurately", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(schema0001);
  db.exec(schema0003);

  // Anchor now at 2026-12-29 12:00 UTC+8 (04:00Z)
  const nowMs = Date.parse("2026-12-29T04:00:00Z");

  // Seed history starting 35 days before Dec 29 (2026-11-24):
  // - Window [Dec 23..Dec 29] (last 7d): 4 Three.js, 1 Godot (new), 4 browser, 3动作
  // - Window [Dec 16..Dec 22] (prev 7d): 2 Three.js, 2 Blender, 4 browser, 1动作
  // - Early history [Nov 24..Nov 29] (falls inside prev 30d window, covering 6 days): 6 Three.js, 6 browser
  const ideas = [];
  let id = 1;
  const pushMany = (count, iso, extra) => {
    for (let i = 0; i < count; i++) {
      ideas.push({
        postid: String(id++),
        title: "Game " + id,
        posted_at: iso,
        ...extra,
      });
    }
  };

  pushMany(6, "2026-11-25T04:00:00Z", {
    platform: "browser",
    models: ["Claude"],
    tools: ["Three.js"],
  });
  pushMany(2, "2026-12-18T04:00:00Z", {
    game_type: "动作",
    platform: "browser",
    models: ["Claude"],
    tools: ["Three.js"],
  });
  pushMany(2, "2026-12-20T04:00:00Z", {
    platform: "browser",
    models: ["Claude"],
    tools: ["Blender"],
  });
  pushMany(3, "2026-12-26T04:00:00Z", {
    game_type: "动作",
    platform: "browser",
    models: ["Opus 5.6"],
    tools: ["Three.js"],
  });
  pushMany(1, "2026-12-29T02:00:00Z", {
    game_type: "模拟",
    platform: "mobile",
    models: ["Opus 5.6"],
    tools: ["Three.js", "Godot"],
  });

  saveIdeas(db, ideas);
  const d1 = createD1Adapter(db);

  // 1) 7-day window: full baseline (previous_days = 7)
  const res7 = await queryTrends(d1, new URLSearchParams("days=7"), nowMs);
  assert.equal(res7.days, 7);
  assert.equal(res7.bucket_days, 1);
  assert.equal(res7.coverage.baseline_mode, "full");
  assert.equal(res7.coverage.previous_days, 7);

  const three7 = res7.dimensions.tool.items.find((i) => i.key === "three.js");
  assert.ok(three7);
  assert.equal(three7.label, "Three.js");
  assert.equal(three7.current, 4);
  assert.equal(three7.previous, 2);
  assert.equal(three7.growth_rate, 1); // +100%
  assert.equal(three7.is_new, false);
  assert.equal(three7.series.length, 7);
  assert.equal(
    three7.series.reduce((a, b) => a + b, 0),
    4,
  );
  // Tool share in current 7d: 4 / (4 Three.js + 1 Godot) = 80%; prev 7d: 2 / (2 Three.js + 2 Blender) = 50% -> +30.0pp
  assert.equal(three7.share, 0.8);
  assert.equal(three7.previous_share, 0.5);
  assert.equal(three7.share_delta_pp, 30);

  const godot7 = res7.dimensions.tool.items.find((i) => i.key === "godot");
  assert.ok(godot7);
  assert.equal(godot7.is_new, true);
  assert.equal(godot7.growth_rate, null);

  // 2) 30-day window: partial baseline (first_day = 2026-11-25, prev window = Oct 31..Nov 29 -> 5 covered days)
  const res30 = await queryTrends(d1, new URLSearchParams("days=30"), nowMs);
  assert.equal(res30.coverage.first_day, "2026-11-25");
  assert.equal(res30.coverage.current_days, 30);
  assert.equal(res30.coverage.previous_days, 5);
  assert.equal(res30.coverage.baseline_mode, "daily_avg");
  assert.equal(res30.dimensions.tool.items[0].series.length, 10);

  // 3) 90-day window: no prior history (previous_days = 0 -> baseline_mode = "none")
  const res90 = await queryTrends(d1, new URLSearchParams("days=90"), nowMs);
  assert.equal(res90.coverage.previous_days, 0);
  assert.equal(res90.coverage.baseline_mode, "none");
  for (const item of res90.dimensions.tool.items) {
    assert.equal(item.growth_rate, null);
    assert.equal(item.share_delta_pp, null);
    assert.equal(item.is_new, false);
    assert.equal(item.series.length, 15);
  }
});

test("Worker GET /ideas/trends validates parameters and applies edge cache unless fresh=1", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(schema0001);
  db.exec(schema0003);
  saveIdeas(db, [
    {
      postid: "1",
      title: "Cached Trend Game",
      game_type: "竞技",
      platform: "browser",
      models: ["Gemini"],
      tools: ["Playgama"],
      posted_at: new Date().toISOString(),
    },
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

  const bad = await worker.fetch(new Request("https://example.org/ideas/trends?days=14"), env, ctx);
  assert.equal(bad.status, 400);

  const hit1 = await worker.fetch(new Request("https://example.org/ideas/trends?days=7"), env, ctx);
  assert.equal(hit1.status, 200);
  assert.equal(hit1.headers.get("Cache-Control"), "public, max-age=0, s-maxage=300");
  const body1 = await hit1.json();
  assert.equal(body1.days, 7);
  assert.equal(body1.dimensions.game_type.items[0].label, "竞技");
  assert.equal(stored.size, 1);

  const fresh = await worker.fetch(
    new Request("https://example.org/ideas/trends?days=7&fresh=1"),
    env,
    ctx,
  );
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.get("Cache-Control"), "no-store");
});

test("frontend trend helpers, sorting, badges, and URL search params work end-to-end", async (t) => {
  // URL search validation & round-trip
  const trendUrl = stringifySearch({ view: "trends", days: 30, tool: ["three.js"] });
  assert.deepEqual(validateSearch(parseSearch(trendUrl)), {
    view: "trends",
    days: 30,
    tool: ["three.js"],
  });
  // Ignore invalid days and drop days when view !== 'trends'
  assert.deepEqual(validateSearch(parseSearch("?view=trends&days=15")), { view: "trends" });
  assert.deepEqual(validateSearch(parseSearch("?days=30&platform=browser")), {
    platform: ["browser"],
  });

  // Sort modes: popular vs rising (filters <3 noise when totalCurrent >= 30)
  const sampleItems = [
    {
      key: "a",
      label: "Mainstream",
      current: 50,
      previous: 55,
      share: 0.5,
      previous_share: 0.65,
      growth_rate: -0.0909,
      share_delta_pp: -15,
      is_new: false,
      series: [25, 25],
    },
    {
      key: "b",
      label: "Breakout",
      current: 20,
      previous: 4,
      share: 0.2,
      previous_share: 0.05,
      growth_rate: 4,
      share_delta_pp: 15,
      is_new: false,
      series: [5, 15],
    },
    {
      key: "c",
      label: "TinyFluke",
      current: 1,
      previous: 0,
      share: 0.01,
      previous_share: 0,
      growth_rate: null,
      share_delta_pp: 1,
      is_new: true,
      series: [0, 1],
    },
  ];
  assert.deepEqual(
    sortTrendItems(sampleItems, "popular", 100).map((i) => i.key),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    sortTrendItems(sampleItems, "rising", 100).map((i) => i.key),
    ["b", "a"],
  );

  // Badges & share delta formatting
  assert.deepEqual(formatGrowthBadge(sampleItems[0], "full"), { text: "▼ -9%", tone: "down" });
  assert.deepEqual(formatGrowthBadge(sampleItems[1], "full"), { text: "▲ +400%", tone: "up" });
  assert.deepEqual(formatGrowthBadge(sampleItems[2], "full"), { text: "★ 新上榜", tone: "new" });
  assert.equal(formatGrowthBadge(sampleItems[1], "none"), null);
  assert.equal(formatShareDelta(15), "份额 +15.0%p");
  assert.equal(formatShareDelta(-3.2), "份额 -3.2%p");
  assert.equal(formatShareDelta(null), null);

  // fetchTrends client request
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push(String(url));
    return Response.json(buildTrends(30, Date.now(), null, [], []));
  });
  const signal = new AbortController().signal;
  await fetchTrends(30, false, signal);
  await fetchTrends(90, true, signal);
  assert.deepEqual(seen, ["/ideas/trends?days=30", "/ideas/trends?days=90&fresh=1"]);

  // Hover tooltip descriptions include both metric definition and item numbers
  const win = {
    current_start: "2026-12-23",
    current_end: "2026-12-29",
    previous_start: "2026-12-16",
    previous_end: "2026-12-22",
  };
  assert.match(describeDimensionTotal("game_type").body, /未注明类型/);
  const spark30 = describeSparkline(
    { ...sampleItems[1], series: [2, 3, 5, 10] },
    { days: 30, bucket_days: 3, window: win },
    "次提及",
  );
  assert.match(spark30.title, /每点 = 3 天/);
  assert.match(spark30.body, /2 → 3 → 5 → 10/);
  assert.match(
    describeCountAndShare(sampleItems[1], { total_current: 100 }, win, "次提及").body,
    /20\.0%/,
  );
  assert.match(describeShareDelta(sampleItems[1], win).body, /\+15\.0%p/);
  assert.match(
    describeGrowthBadge(
      sampleItems[1],
      { first_day: "2026-11-24", current_days: 7, previous_days: 7, baseline_mode: "full" },
      win,
      "次提及",
    ).body,
    /\(本期 20 − 上期 4\) ÷ 上期 4 = \+400%/,
  );
  assert.match(
    describeGrowthBadge(
      sampleItems[1],
      { first_day: "2026-11-24", current_days: 30, previous_days: 6, baseline_mode: "daily_avg" },
      win,
      "次提及",
    ).title,
    /日均/,
  );
});
