import assert from "node:assert/strict";
import test from "node:test";
import { fetchPage, fetchTotal, refreshNotice } from "../web/src/lib/filters.ts";

test("gallery checks live totals and bypasses stale first pages without losing filters", async (t) => {
  const signal = new AbortController().signal;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.signal, signal);
    requests.push(new URL(url, "https://example.org"));
    return Response.json({ total: 48, ideas: [], next_cursor: null });
  });
  assert.equal(await fetchTotal(signal), 48);
  const filters = { sort: "oldest", tool: ["blender", "godot"] };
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
    assert.deepEqual(url.searchParams.getAll("tool"), filters.tool);
  }
});

test("refresh reports catalog growth even when the visible 20 games do not change", () => {
  assert.equal(refreshNotice(25, 48), "全库新增 23 款游戏");
  assert.equal(refreshNotice(48, 48), "已是最新");
  assert.equal(refreshNotice(undefined, 48), "");
});
