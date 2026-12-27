import assert from "node:assert/strict";
import test from "node:test";
import { checkSite, dataOnly } from "../scripts/release.mjs";

test("only legacy JSON changes at the repository root skip deployment", () => {
  assert.equal(dataOnly(["ideas.json", "ideas-0002.json"]), true);
  for (const paths of [[], ["web/ideas.json"], ["ideas.json", "README.md"], ["ideas.json.bak"]]) {
    assert.equal(dataOnly(paths), false);
  }
});

test("release checks the exact revision, D1 and uncached IDs without writing", async (t) => {
  const site = "https://preview.invalid";
  const sha = "b".repeat(40);
  const last_updated = "2026-12-27T00:00:00Z";
  const postid = "2136990964694782423";
  const stats = { store_path: "d1:ideas", total: 1, last_updated };
  const page = { total: 1, ideas: [{ postid }] };
  const responses = [
    new Response(`<meta name="revision" content="${sha}">`),
    Response.json(stats),
    Response.json(page),
  ];
  const request = t.mock.method(globalThis, "fetch", async () => responses.shift());
  assert.deepEqual(await checkSite(site, sha), { total: 1, last_updated, ids: [postid] });
  assert.deepEqual(request.mock.calls.map(({ arguments: [url, options] }) => {
    assert.equal(options.method ?? "GET", "GET");
    return url;
  }), [site + "/?revision=" + sha, site + "/stats", site + "/ideas?limit=3&fresh=1"]);

  responses.push(new Response(`<p>${sha}</p>`));
  await assert.rejects(checkSite(site, sha), /版本不匹配/);
  for (const [summary, list] of [
    [{ ...stats, store_path: "ideas.json" }, page],
    [stats, { ...page, total: 2 }],
    [stats, { ...page, ideas: [{ postid: 123 }] }],
  ]) {
    responses.push(new Response(`<meta name="revision" content="${sha}">`), Response.json(summary), Response.json(list));
    await assert.rejects(checkSite(site, sha), /数据异常/);
  }
});
