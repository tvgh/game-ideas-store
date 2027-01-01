import assert from "node:assert/strict";
import test from "node:test";
import { fetchPage, fetchTotal, refreshNotice } from "../web/src/lib/filters.ts";
import { fetchIdea, fetchRelatedIdeas, gameLink, parseSearch, stringifySearch, validateSearch } from "../web/src/lib/game-link.ts";

test("gallery checks live totals and bypasses stale first pages without losing filters", async (t) => {
  const signal = new AbortController().signal;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.signal, signal);
    requests.push(new URL(url, "https://example.org"));
    return Response.json({ total: 48, ideas: [], next_cursor: null });
  });
  assert.equal(await fetchTotal(signal), 48);
  const filters = { sort: "oldest", tool: ["blender", "godot"], game_type: ["模拟", "竞技"], prompt: 1 };
  await fetchPage(filters, null, signal);
  await fetchPage(filters, "1798257444000000000", signal);
  const [stats, first, next] = requests;
  assert.equal(stats.pathname, "/stats");
  assert.equal(first.pathname, "/ideas");
  assert.equal(first.searchParams.get("fresh"), "1");
  assert.equal(first.searchParams.get("facets"), "1");
  assert.equal(next.searchParams.get("cursor"), "1798257444000000000");
  assert.equal(next.searchParams.has("facets"), false);
  for (const url of [first, next]) {
    assert.equal(url.searchParams.get("sort"), "oldest");
    assert.equal(url.searchParams.get("prompt"), "1");
    assert.deepEqual(url.searchParams.getAll("tool"), filters.tool);
    assert.deepEqual(url.searchParams.getAll("game_type"), filters.game_type);
  }
});

test("refresh reports catalog growth even when the visible 20 games do not change", () => {
  assert.equal(refreshNotice(25, 48), "全库新增 23 款游戏");
  assert.equal(refreshNotice(48, 48), "已是最新");
  assert.equal(refreshNotice(undefined, 48), "");
});

test("game links preserve decimal IDs without changing the gallery filters", () => {
  for (const game of ["1", "2136990964694782423", "000123456789012345678901234567"]) {
    for (const sort of ["oldest", "favorites", "favorites_7d", "favorites_30d", "searches"]) {
      const filters = { q: "双人 + 合作", game_type: ["策略", "动作"], tool: ["blender", "godot"], playable: 1, prompt: 1, sort };
      assert.equal(gameLink(game), "/?game=" + game);
      const search = stringifySearch({ ...filters, game });
      assert.equal(new URLSearchParams(search).get("game"), game);
      assert.deepEqual(validateSearch(parseSearch(search)), { ...filters, game });
      assert.deepEqual(validateSearch(parseSearch(stringifySearch(filters))), filters);
    }
  }
});

test("malformed or ambiguous game IDs leave the gallery usable", () => {
  for (const value of ["", "1.5", "1e2", "-1", "123/abc", "2&game=3", "9".repeat(31)]) {
    const search = parseSearch("?repo=1&game=" + value);
    assert.equal(search.game, undefined);
    assert.deepEqual(validateSearch(search), { repo: 1 });
  }
});

test("shared links request the exact game and distinguish missing records from outages", async (t) => {
  const signal = new AbortController().signal;
  const postid = "2136990964694782423";
  const statuses = [200, 404, 503];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/ideas/" + postid);
    assert.equal(options.signal, signal);
    return Response.json({ postid }, { status: statuses.shift() });
  });
  assert.deepEqual(await fetchIdea(postid, signal), { postid });
  assert.equal(await fetchIdea(postid, signal), null);
  await assert.rejects(fetchIdea(postid, signal), /暂时无法加载/);
});

test("fetchRelatedIdeas requests /ideas/:postid/related and degrades 404 to an empty list", async (t) => {
  const signal = new AbortController().signal;
  const postid = "2136990964694782423";
  const responses = [
    Response.json({ ideas: [{ postid: "1", title: "A" }, { postid: "2", title: "B" }] }),
    Response.json({ detail: "Not found" }, { status: 404 }),
    Response.json({ detail: "Unavailable" }, { status: 503 }),
  ];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/ideas/" + postid + "/related");
    assert.equal(options.signal, signal);
    return responses.shift();
  });
  assert.deepEqual(
    (await fetchRelatedIdeas(postid, signal)).map((i) => i.postid),
    ["1", "2"],
  );
  assert.deepEqual(await fetchRelatedIdeas(postid, signal), []);
  await assert.rejects(fetchRelatedIdeas(postid, signal), /暂时无法加载/);
});
